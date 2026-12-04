import { createHash, randomBytes, randomUUID } from 'node:crypto';

const WS_GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';
const MAX_PAYLOAD_BYTES = 1024 * 1024; // 1 MiB
const DEFAULT_ICE_SERVERS = [
  { urls: 'stun:stun.l.google.com:19302' },
  { urls: 'stun:stun1.l.google.com:19302' },
];

export function getIceServers(env = process.env) {
  if (!env.WEBRTC_ICE_SERVERS) return DEFAULT_ICE_SERVERS;
  try {
    const parsed = JSON.parse(env.WEBRTC_ICE_SERVERS);
    return Array.isArray(parsed) && parsed.length ? parsed : DEFAULT_ICE_SERVERS;
  } catch {
    return DEFAULT_ICE_SERVERS;
  }
}

function encodeFrame(opcode, payload) {
  const data = typeof payload === 'string' ? Buffer.from(payload, 'utf8') : payload;
  const len = data.length;
  let header;
  if (len < 126) {
    header = Buffer.allocUnsafe(2);
    header[0] = 0x80 | opcode;
    header[1] = len;
  } else if (len < 65536) {
    header = Buffer.allocUnsafe(4);
    header[0] = 0x80 | opcode;
    header[1] = 126;
    header.writeUInt16BE(len, 2);
  } else {
    header = Buffer.allocUnsafe(10);
    header[0] = 0x80 | opcode;
    header[1] = 127;
    header.writeBigUInt64BE(BigInt(len), 2);
  }
  return Buffer.concat([header, data]);
}

function attachWebSocket(socket, onMessage, onClose) {
  let buffer = Buffer.alloc(0);
  let closed = false;

  function send(data) {
    if (closed || socket.destroyed) return;
    socket.write(encodeFrame(0x1, typeof data === 'string' ? data : JSON.stringify(data)));
  }

  function close(code = 1000, reason = '') {
    if (closed) return;
    closed = true;
    if (!socket.destroyed) {
      const reasonBuf = Buffer.from(reason, 'utf8');
      const payload = Buffer.allocUnsafe(2 + reasonBuf.length);
      payload.writeUInt16BE(code, 0);
      reasonBuf.copy(payload, 2);
      socket.end(encodeFrame(0x8, payload));
    }
    onClose();
  }

  socket.on('data', chunk => {
    buffer = Buffer.concat([buffer, chunk]);
    while (buffer.length >= 2) {
      const first = buffer[0];
      const second = buffer[1];
      const opcode = first & 0x0f;
      const masked = (second & 0x80) !== 0;
      let length = second & 0x7f;
      let offset = 2;

      if (length === 126) {
        if (buffer.length < 4) return;
        length = buffer.readUInt16BE(2);
        offset = 4;
      } else if (length === 127) {
        if (buffer.length < 10) return;
        const bigLen = buffer.readBigUInt64BE(2);
        if (bigLen > BigInt(MAX_PAYLOAD_BYTES)) {
          return close(1009, 'Message too large');
        }
        length = Number(bigLen);
        offset = 10;
      }

      if (length > MAX_PAYLOAD_BYTES) {
        return close(1009, 'Message too large');
      }

      const maskBytes = masked ? 4 : 0;
      if (buffer.length < offset + maskBytes + length) return;

      let payload = buffer.subarray(offset + maskBytes, offset + maskBytes + length);
      if (masked) {
        const mask = buffer.subarray(offset, offset + 4);
        const unmasked = Buffer.allocUnsafe(length);
        for (let i = 0; i < length; i++) {
          unmasked[i] = payload[i] ^ mask[i & 3];
        }
        payload = unmasked;
      }
      buffer = buffer.subarray(offset + maskBytes + length);

      if (opcode === 0x8) {
        return close(1000, 'Normal closure');
      }
      if (opcode === 0x9) {
        if (!socket.destroyed) socket.write(encodeFrame(0xA, payload));
        continue;
      }
      if (opcode === 0xA) continue;
      if (opcode === 0x1) {
        onMessage(payload.toString('utf8'));
      }
    }
  });

  socket.on('close', () => {
    if (!closed) {
      closed = true;
      onClose();
    }
  });
  socket.on('error', () => {
    if (!closed) {
      closed = true;
      onClose();
    }
  });

  return { send, close };
}

export function createCallSignaling({ env = process.env } = {}) {
  const rooms = new Map();
  const iceServers = getIceServers(env);

  function ensureRoom(roomId) {
    if (!rooms.has(roomId)) {
      rooms.set(roomId, {
        id: roomId,
        createdAt: new Date().toISOString(),
        peers: new Map(),
      });
    }
    return rooms.get(roomId);
  }

  function createRoom() {
    const roomId = randomBytes(6).toString('base64url');
    const room = ensureRoom(roomId);
    return {
      roomId: room.id,
      createdAt: room.createdAt,
      participants: room.peers.size,
      iceServers,
    };
  }

  function getRoom(roomId) {
    const room = rooms.get(roomId);
    if (!room) return null;
    return {
      roomId: room.id,
      createdAt: room.createdAt,
      participants: room.peers.size,
      iceServers,
    };
  }

  function handleUpgrade(request, socket) {
    const url = new URL(request.url, 'http://localhost');
    const match = /^\/ws\/call\/([A-Za-z0-9_-]{4,64})$/.exec(url.pathname);
    if (!match) {
      socket.write('HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n');
      socket.destroy();
      return false;
    }

    const key = request.headers['sec-websocket-key'];
    const upgrade = request.headers.upgrade?.toLowerCase();
    if (!key || upgrade !== 'websocket') {
      socket.write('HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n');
      socket.destroy();
      return true;
    }

    const accept = createHash('sha1').update(`${key}${WS_GUID}`).digest('base64');
    socket.write([
      'HTTP/1.1 101 Switching Protocols',
      'Upgrade: websocket',
      'Connection: Upgrade',
      `Sec-WebSocket-Accept: ${accept}`,
      '\r\n',
    ].join('\r\n'));

    const roomId = match[1];
    const room = ensureRoom(roomId);
    const peerId = randomUUID();
    const existingPeers = [...room.peers.keys()];

    const ws = attachWebSocket(
      socket,
      raw => {
        let msg;
        try {
          msg = JSON.parse(raw);
        } catch {
          return;
        }
        if (!msg || typeof msg !== 'object') return;

        if (msg.type === 'ping') {
          ws.send({ type: 'pong' });
          return;
        }

        if (msg.to && room.peers.has(msg.to)) {
          room.peers.get(msg.to).send({ ...msg, from: peerId });
          return;
        }

        if (['mute', 'unmute', 'hangup', 'ringing'].includes(msg.type)) {
          for (const [otherId, peer] of room.peers) {
            if (otherId !== peerId) peer.send({ ...msg, from: peerId });
          }
        }
      },
      () => {
        if (!room.peers.delete(peerId)) return;
        for (const peer of room.peers.values()) {
          peer.send({ type: 'peer-left', peerId });
        }
        if (room.peers.size === 0) {
          rooms.delete(roomId);
        }
      },
    );

    room.peers.set(peerId, ws);
    ws.send({
      type: 'welcome',
      roomId,
      peerId,
      peers: existingPeers,
      iceServers,
    });
    for (const [otherId, peer] of room.peers) {
      if (otherId !== peerId) {
        peer.send({ type: 'peer-joined', peerId });
      }
    }

    return true;
  }

  return {
    createRoom,
    getRoom,
    handleUpgrade,
    iceServers,
  };
}
