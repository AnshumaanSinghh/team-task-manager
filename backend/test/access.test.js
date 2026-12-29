// Access-control test: who can become an admin, and what members can do with their own
// and with other people's projects. Needs a throwaway MongoDB, like api.test.js, and
// uses its own database next to it (name + "_access"), which is dropped at the end.
const test = require('node:test');
const assert = require('node:assert/strict');

const URI = process.env.TEST_MONGO_URI;

function ownDatabase(uri) {
  const url = new URL(uri);
  url.pathname = `/${url.pathname.slice(1) || 'taskflow_test'}_access`;
  return url.toString();
}

test('Access control', { skip: !URI && 'set TEST_MONGO_URI to run' }, async (t) => {
  process.env.MONGO_URI = ownDatabase(URI);
  process.env.JWT_SECRET = 'test-secret';
  delete process.env.ALLOW_ADMIN_SIGNUP;
  for (const key of ['GROQ_API_KEY', 'GEMINI_API_KEY', 'OPENROUTER_API_KEY']) delete process.env[key];

  const mongoose = require('mongoose');
  const app = require('../server');
  const User = require('../models/User');

  const server = app.listen(0);
  const base = `http://127.0.0.1:${server.address().port}/api`;
  t.after(async () => {
    server.close();
    await mongoose.connection.dropDatabase();
    await mongoose.disconnect();
  });

  // Each simulated client gets its own address, so the sign-up rate limit stays out of the way.
  let client = 0;
  const call = async (method, path, token, body) => {
    client += 1;
    const res = await fetch(base + path, {
      method,
      headers: {
        'Content-Type': 'application/json',
        'X-Forwarded-For': `10.0.${client >> 8}.${client & 255}`,
        ...(token ? { Authorization: `Bearer ${token}` } : {})
      },
      body: body === undefined ? undefined : JSON.stringify(body)
    });
    return { status: res.status, body: await res.json() };
  };
  const ok = (r, status = 200) => {
    assert.equal(r.status, status, JSON.stringify(r.body));
    return r.body;
  };
  const signup = (name, role) => call('POST', '/auth/signup', null, { name, email: `${name.toLowerCase()}@test.dev`, password: 'secret12', ...(role ? { role } : {}) });
  const options = async () => ok(await call('GET', '/auth/signup-options'));
  const admins = () => User.countDocuments({ role: 'Admin' });
  const wipe = async () => {
    ok(await call('GET', '/health'));
    await mongoose.connection.dropDatabase();
  };

  await t.test('only one of many simultaneous sign-ups claims an empty deployment', async () => {
    for (let round = 0; round < 3; round++) {
      await wipe(); // also drops the indexes, as on a brand-new database
      assert.deepEqual(await options(), { adminSignup: true, firstAdmin: true });
      const results = await Promise.all([...Array(8)].map((_, i) => signup(`Racer${i}`, 'Admin')));
      assert.deepEqual(results.map((r) => r.status).sort(), [201, ...Array(7).fill(403)]);
      assert.equal(await admins(), 1);
      const winner = results.find((r) => r.status === 201).body;
      assert.deepEqual(Object.keys(winner).sort(), ['_id', 'email', 'focus', 'name', 'role', 'token']);
      // Sign-ups on other server instances are stopped by the database itself
      await assert.rejects(
        User.collection.insertOne({ name: 'Rival', email: `rival${round}@test.dev`, role: 'Admin', firstAdmin: true }),
        { code: 11000 }
      );
    }
  });

  await t.test('admin sign-up is closed as soon as any account exists', async () => {
    assert.deepEqual(await options(), { adminSignup: false, firstAdmin: false });
    assert.equal((await signup('Late', 'Admin')).status, 403);

    // Accounts from before this rule carry no first-admin marker and still close it
    await wipe();
    await User.create({ name: 'Old Admin', email: 'old@test.dev', password: 'secret12', role: 'Admin' });
    assert.equal((await signup('Late', 'Admin')).status, 403);
    ok(await call('POST', '/auth/login', null, { email: 'old@test.dev', password: 'secret12' }));

    await wipe();
    assert.equal(ok(await signup('First'), 201).role, 'Member');
    assert.equal((await signup('Late', 'Admin')).status, 403);
    assert.equal(await admins(), 0);
  });

  await t.test('only ALLOW_ADMIN_SIGNUP=true opens admin sign-up', async () => {
    for (const value of ['false', '', '1', 'yes']) {
      process.env.ALLOW_ADMIN_SIGNUP = value;
      assert.equal((await signup('Late', 'Admin')).status, 403, `ALLOW_ADMIN_SIGNUP="${value}"`);
    }
    process.env.ALLOW_ADMIN_SIGNUP = 'true';
    assert.deepEqual(await options(), { adminSignup: true, firstAdmin: false });
    assert.equal(ok(await signup('Ada', 'Admin'), 201).role, 'Admin');
    assert.equal(ok(await signup('Alan', 'Admin'), 201).role, 'Admin');
    delete process.env.ALLOW_ADMIN_SIGNUP;
    assert.equal((await signup('Late', 'Admin')).status, 403);
    // Any other role value is an ordinary member
    assert.equal(ok(await signup('Sly', 'admin'), 201).role, 'Member');
  });

  await t.test('members manage their own projects and nobody else\'s', async () => {
    const admin = ok(await call('POST', '/auth/login', null, { email: 'ada@test.dev', password: 'secret12' }));
    const owner = ok(await signup('Olive'), 201);
    const other = ok(await signup('Omar'), 201);
    const deadline = new Date(Date.now() + 3 * 86400000).toISOString();

    // A new member can create a project and everything in it
    const project = ok(await call('POST', '/projects', owner.token, { name: 'Mine', description: 'My plan', members: [other._id] }), 201);
    const pid = project._id;
    assert.equal(project.createdBy._id, owner._id);
    assert.deepEqual(project.members.map((m) => m._id), [owner._id], 'strangers cannot be added, so their email stays private');
    ok(await call('PUT', `/projects/${pid}`, owner.token, { name: 'Mine v2', members: [other._id] }));
    assert.deepEqual(ok(await call('GET', '/auth/users', owner.token)).map((u) => u._id), [owner._id]);

    const task = ok(await call('POST', '/tasks', owner.token, { title: 'Secret plan', projectId: pid, deadline, assignedTo: owner._id }), 201);
    const tid = task._id;
    assert.equal(ok(await call('PUT', `/tasks/${tid}`, owner.token, { title: 'Secret plan 2', priority: 'High' })).title, 'Secret plan 2');
    ok(await call('POST', '/tasks/ai-create', owner.token, { prompt: 'Write docs tomorrow', projectId: pid }), 201);
    const plan = ok(await call('POST', '/tasks/ai-plan', owner.token, { prompt: 'Launch a website', projectId: pid }));
    ok(await call('POST', '/tasks/bulk', owner.token, { projectId: pid, tasks: plan.tasks.slice(0, 1) }), 201);
    const comment = ok(await call('POST', `/tasks/${tid}/comments`, owner.token, { text: 'Private note' }), 201);
    ok(await call('PUT', `/tasks/${tid}/comments/${comment._id}/decision`, owner.token));
    ok(await call('POST', `/projects/${pid}/share`, owner.token));

    const reads = [
      ['GET', `/projects/${pid}`], ['GET', `/projects/${pid}/activity`], ['GET', `/projects/${pid}/pulse`],
      ['GET', `/projects/${pid}/playback-highlights`], ['GET', `/projects/${pid}/standup`],
      ['GET', `/tasks?projectId=${pid}`], ['GET', `/tasks/${tid}/comments`], ['GET', `/tasks/${tid}/suggest-next-step`],
      ['GET', `/team/workload?projectId=${pid}`]
    ];
    const teamwork = [
      ['PUT', `/tasks/${tid}`, { status: 'In Progress' }], ['POST', `/tasks/${tid}/comments`, { text: 'Hi' }],
      ['POST', `/tasks/${tid}/focus`, { minutes: 25 }], ['POST', `/tasks/${tid}/kudos`]
    ];
    const manage = [
      ['PUT', `/projects/${pid}`, { name: 'Taken over' }], ['DELETE', `/projects/${pid}`],
      ['POST', `/projects/${pid}/share`], ['DELETE', `/projects/${pid}/share`],
      ['POST', '/tasks', { title: 'Injected', projectId: pid, deadline }], ['PUT', `/tasks/${tid}`, { title: 'Defaced' }],
      ['DELETE', `/tasks/${tid}`], ['PUT', `/tasks/${tid}/comments/${comment._id}/decision`], ['DELETE', `/tasks/${tid}/comments/${comment._id}`],
      ['POST', '/tasks/ai-create', { prompt: 'Injected', projectId: pid }], ['POST', '/tasks/ai-plan', { prompt: 'Injected', projectId: pid }],
      ['POST', '/tasks/bulk', { projectId: pid, tasks: [{ title: 'Injected' }] }]
    ];
    const refused = async (requests, token, who) => {
      for (const [method, path, body] of requests) {
        assert.equal((await call(method, path, token, body)).status, 403, `${who}: ${method} ${path}`);
      }
    };
    const snapshot = async () => ({
      project: ok(await call('GET', `/projects/${pid}`, owner.token)),
      tasks: ok(await call('GET', `/tasks?projectId=${pid}`, owner.token)),
      comments: ok(await call('GET', `/tasks/${tid}/comments`, owner.token))
    });

    // Another member can neither see nor change any of it, not even with a project of their own
    const theirs = ok(await call('POST', '/projects', other.token, { name: 'Theirs', description: 'Other plan' }), 201);
    const before = await snapshot();
    await refused([...reads, ...teamwork, ...manage], other.token, 'outsider');
    assert.deepEqual(ok(await call('GET', '/projects', other.token)).map((p) => p._id), [theirs._id]);
    assert.deepEqual(ok(await call('GET', '/tasks', other.token)), []);
    assert.equal(ok(await call('GET', '/tasks/dashboard', other.token)).total, 0);
    await refused([['GET', `/projects/${theirs._id}`], ['DELETE', `/projects/${theirs._id}`]], owner.token, 'owner of another project');
    // A blocker or an assignee from someone else's project is rejected too
    assert.equal((await call('POST', '/tasks', other.token, { title: 'Peek', projectId: theirs._id, deadline, blockedBy: [tid] })).status, 400);
    assert.equal((await call('POST', '/tasks', other.token, { title: 'Peek', projectId: theirs._id, deadline, assignedTo: owner._id })).status, 400);

    // Added by an admin, they can take part but still not manage
    ok(await call('PUT', `/projects/${pid}`, admin.token, { members: [other._id] }));
    await refused(manage, other.token, 'project member');
    for (const [method, path] of reads) ok(await call(method, path, other.token));
    const after = await snapshot();
    assert.deepEqual(after.tasks, before.tasks);
    assert.deepEqual(after.comments, before.comments);
    assert.equal(after.project.name, 'Mine v2');
    assert.equal(after.project.shareId, before.project.shareId);

    // People who already share a project can be added, and the creator can remove them
    assert.equal(ok(await call('POST', '/projects', other.token, { name: 'Joint', description: 'Together', members: [owner._id] }), 201).members.length, 2);
    assert.equal(ok(await call('PUT', `/projects/${pid}`, owner.token, { members: [] })).members.length, 1);
    await refused(reads, other.token, 'removed member');

    // Admin powers are unchanged, and the owner can delete what is theirs
    ok(await call('DELETE', `/projects/${theirs._id}`, admin.token));
    ok(await call('DELETE', `/tasks/${tid}`, owner.token));
    ok(await call('DELETE', `/projects/${pid}`, owner.token));
    assert.equal((await call('GET', `/projects/${pid}`, owner.token)).status, 404);
  });
});
