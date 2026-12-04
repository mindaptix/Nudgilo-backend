import assert from 'node:assert/strict';
import test from 'node:test';
import { createApp } from './server.js';
import { openStore } from './store.js';

function nextMessage(ws) {
  return new Promise((resolve, reject) => {
    const onMessage = event => {
      cleanup();
      resolve(JSON.parse(event.data));
    };
    const onError = err => {
      cleanup();
      reject(err);
    };
    function cleanup() {
      ws.removeEventListener('message', onMessage);
      ws.removeEventListener('error', onError);
    }
    ws.addEventListener('message', onMessage);
    ws.addEventListener('error', onError);
  });
}

test('creates a WebRTC call URL and relays real-time audio signaling between peers', async t => {
  const store = openStore(':memory:');
  const server = createApp({ store, token: 'test-token' });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => server.close(() => { store.close(); resolve(); })));

  const { port } = server.address();
  const base = `http://127.0.0.1:${port}`;
  const auth = { Authorization: 'Bearer test-token' };

  const createRes = await fetch(`${base}/api/v1/calls`, { method: 'POST', headers: auth });
  assert.equal(createRes.status, 201);
  const created = await createRes.json();
  assert.match(created.roomId, /^[A-Za-z0-9_-]+$/);
  assert.equal(created.callUrl, `${base}/call/${created.roomId}`);
  assert.equal(created.wsUrl, `ws://127.0.0.1:${port}/ws/call/${created.roomId}`);
  assert.ok(Array.isArray(created.iceServers) && created.iceServers.length > 0);

  const pageRes = await fetch(created.callUrl);
  assert.equal(pageRes.status, 200);
  assert.match(pageRes.headers.get('content-type'), /text\/html/);
  const html = await pageRes.text();
  assert.match(html, /RTCPeerConnection/);

  const ws1 = new WebSocket(created.wsUrl);
  const ws1WelcomePromise = nextMessage(ws1);
  const ws1Welcome = await ws1WelcomePromise;
  assert.equal(ws1Welcome.type, 'welcome');
  assert.equal(ws1Welcome.roomId, created.roomId);
  assert.deepEqual(ws1Welcome.peers, []);

  const ws1JoinedPromise = nextMessage(ws1);
  const ws2 = new WebSocket(created.wsUrl);
  const ws2Welcome = await nextMessage(ws2);
  const ws1Joined = await ws1JoinedPromise;

  assert.equal(ws2Welcome.type, 'welcome');
  assert.deepEqual(ws2Welcome.peers, [ws1Welcome.peerId]);
  assert.equal(ws1Joined.type, 'peer-joined');
  assert.equal(ws1Joined.peerId, ws2Welcome.peerId);

  const roomRes = await fetch(`${base}/api/v1/calls/${created.roomId}`, { headers: auth });
  assert.equal(roomRes.status, 200);
  const roomInfo = await roomRes.json();
  assert.equal(roomInfo.participants, 2);

  const offerPromise = nextMessage(ws1);
  ws2.send(JSON.stringify({ type: 'offer', to: ws1Welcome.peerId, sdp: { type: 'offer', sdp: 'v=0' } }));
  const relayedOffer = await offerPromise;
  assert.equal(relayedOffer.type, 'offer');
  assert.equal(relayedOffer.from, ws2Welcome.peerId);
  assert.equal(relayedOffer.sdp.sdp, 'v=0');

  const answerPromise = nextMessage(ws2);
  ws1.send(JSON.stringify({ type: 'answer', to: ws2Welcome.peerId, sdp: { type: 'answer', sdp: 'v=0' } }));
  const relayedAnswer = await answerPromise;
  assert.equal(relayedAnswer.type, 'answer');
  assert.equal(relayedAnswer.from, ws1Welcome.peerId);

  const leftPromise = nextMessage(ws1);
  ws2.close();
  const left = await leftPromise;
  assert.equal(left.type, 'peer-left');
  assert.equal(left.peerId, ws2Welcome.peerId);

  ws1.close();
});
