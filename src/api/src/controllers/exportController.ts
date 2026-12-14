import { Request, Response } from 'express';
import { exportService } from '../services/exportService.js';
import { AppleJobLockError } from '../helpers/jobLock.js';

function pagination(query: Request['query']): { page: number; limit: number } {
  const page = Math.max(1, Number(query.page) || 1);
  const limit = Math.min(200, Math.max(1, Number(query.limit) || 20));
  return { page, limit };
}

export class ExportController {
  async status(_req: Request, res: Response): Promise<void> {
    try {
      res.json(await exportService.getStatus());
    } catch (error) {
      console.error('[export] status failed:', error);
      res.status(500).json({ error: 'Failed to read export status' });
    }
  }

  async start(_req: Request, res: Response): Promise<void> {
    try {
      const result = await exportService.start();
      res.json(result);
    } catch (error) {
      if (error instanceof AppleJobLockError) {
        res.status(409).json({ error: error.message, lock: error.heldBy });
        return;
      }
      console.error('[export] start failed:', error);
      res.status(500).json({ error: 'Failed to start export' });
    }
  }

  async stop(_req: Request, res: Response): Promise<void> {
    try {
      res.json({ session: await exportService.stop() });
    } catch (error) {
      console.error('[export] stop failed:', error);
      res.status(500).json({ error: 'Failed to stop export' });
    }
  }

  async sessions(req: Request, res: Response): Promise<void> {
    try {
      const { page, limit } = pagination(req.query);
      res.json(await exportService.listSessions(page, limit));
    } catch (error) {
      console.error('[export] sessions failed:', error);
      res.status(500).json({ error: 'Failed to read export sessions' });
    }
  }

  async session(req: Request, res: Response): Promise<void> {
    try {
      const result = await exportService.getSession(req.params.id);
      if (!result) {
        res.status(404).json({ error: 'Export session not found' });
        return;
      }
      res.json(result);
    } catch (error) {
      console.error('[export] session failed:', error);
      res.status(500).json({ error: 'Failed to read export session' });
    }
  }

  async pending(req: Request, res: Response): Promise<void> {
    try {
      const { page, limit } = pagination(req.query);
      res.json(await exportService.listPending(page, limit));
    } catch (error) {
      console.error('[export] pending failed:', error);
      res.status(500).json({ error: 'Failed to read pending exports' });
    }
  }
}

export const exportController = new ExportController();
