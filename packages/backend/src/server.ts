import { createServer as createHttpServer, type Server as HttpServer } from 'node:http';
import {
  DEFAULT_DECK,
  resolveDeck,
  type CreateRoomRequest,
  type CreateRoomResponse,
} from '@scrum-poker/shared';
import cors from 'cors';
import express, { type Express } from 'express';
import { Server } from 'socket.io';
import { startRoomCleanup } from './cleanup.js';
import { parseCorsOrigins } from './config.js';
import { createRoom } from './rooms.js';
import { registerSocketHandlers } from './socketHandlers.js';

export interface ServerConfig {
  /** Allowed CORS origin(s): a single origin, comma-separated list, or array. */
  corsOrigin: string | string[];
  /** Express `trust proxy` hop count (e.g. 1 behind Railway), or `false` to disable. */
  trustProxy?: number | boolean;
  /** Rooms with no activity for this long are deleted. */
  roomTtlMs: number;
  cleanupIntervalMs: number;
}

export interface AppServer {
  app: Express;
  httpServer: HttpServer;
  io: Server;
  /** Stops the cleanup timer and closes the Socket.io and HTTP servers. */
  close: () => Promise<void>;
}

/** Builds the HTTP + Socket.io server without listening, so tests can bind any port. */
export function createServer(config: ServerConfig): AppServer {
  const corsOrigins = Array.isArray(config.corsOrigin)
    ? config.corsOrigin
    : parseCorsOrigins(config.corsOrigin);

  const app = express();
  if (config.trustProxy) {
    app.set('trust proxy', config.trustProxy);
  }
  app.use(cors({ origin: corsOrigins }));
  app.use(express.json());

  app.get('/health', (_req, res) => {
    res.status(200).json({ status: 'ok' });
  });

  app.post('/api/rooms', (req, res) => {
    const { deckId = DEFAULT_DECK, customCards } = (req.body ?? {}) as CreateRoomRequest;
    const deck = resolveDeck(deckId, customCards);
    if (!deck) {
      res.status(400).json({ error: 'invalid_deck' });
      return;
    }
    const room = createRoom(deck);
    const body: CreateRoomResponse = { roomCode: room.code };
    res.status(201).json(body);
  });

  const httpServer = createHttpServer(app);
  const io = new Server(httpServer, { cors: { origin: corsOrigins } });
  registerSocketHandlers(io);
  const stopCleanup = startRoomCleanup(io, config.roomTtlMs, config.cleanupIntervalMs);

  const close = async () => {
    stopCleanup();
    // io.close() also closes the underlying HTTP server and disconnects clients.
    await new Promise<void>((resolve) => void io.close(() => resolve()));
  };

  return { app, httpServer, io, close };
}
