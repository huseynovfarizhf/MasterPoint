import test from 'node:test';
import assert from 'node:assert/strict';
import { eventStreamParser, type ServerEvent } from '../src/eventStream';

test('server event parser preserves adjacent and split frames across reads', () => {
  const events: ServerEvent[] = [];
  const feed = eventStreamParser(event => events.push(event));

  feed(': keepalive\r\n\r\nevent: ch');
  feed('at\r\ndata: {"conversationId":"work-1",\r\n');
  assert.deepEqual(events, []);
  feed('data: "unreadTotal":1}\r\n\r');
  feed('\nevent: session\ndata: {"reason":"expired"}\n\n');

  assert.deepEqual(events, [
    { name: 'chat', data: { conversationId: 'work-1', unreadTotal: 1 } },
    { name: 'session', data: { reason: 'expired' } },
  ]);
});

test('malformed or non-object events cannot erase following events', () => {
  const events: ServerEvent[] = [];
  const feed = eventStreamParser(event => events.push(event));

  feed('event: chat\ndata: incomplete\n\nevent: chat\ndata: null\n\nevent: ready\ndata: {}\n\n');

  assert.deepEqual(events, [{ name: 'ready', data: {} }]);
});
