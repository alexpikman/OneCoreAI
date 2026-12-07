import type { ServerModuleRouteContext } from '../../../server/module-system/moduleRouteAdapter';
import { createNote, deleteNote, listNotes, updateNote } from '../../../server/notesManager';

export function registerNotesRoutes(ctx: ServerModuleRouteContext): void {
  const { app } = ctx;

  app.get('/api/notes', (_req, res) => {
    try {
      res.json({ ok: true, notes: listNotes() });
    } catch (err) {
      res.status(500).json({ ok: false, error: err instanceof Error ? err.message : 'Не удалось загрузить заметки' });
    }
  });

  app.post('/api/notes', (req, res) => {
    try {
      const note = createNote({ title: req.body?.title, content: req.body?.content });
      res.status(201).json({ ok: true, note });
    } catch (err) {
      res.status(400).json({ ok: false, error: err instanceof Error ? err.message : 'Не удалось создать заметку' });
    }
  });

  app.put('/api/notes/:id', (req, res) => {
    try {
      const note = updateNote(req.params.id, { title: req.body?.title, content: req.body?.content });
      if (!note) {
        res.status(404).json({ ok: false, error: 'Заметка не найдена' });
        return;
      }
      res.json({ ok: true, note });
    } catch (err) {
      res.status(400).json({ ok: false, error: err instanceof Error ? err.message : 'Не удалось сохранить заметку' });
    }
  });

  app.delete('/api/notes/:id', (req, res) => {
    try {
      if (!deleteNote(req.params.id)) {
        res.status(404).json({ ok: false, error: 'Заметка не найдена' });
        return;
      }
      res.json({ ok: true });
    } catch (err) {
      res.status(400).json({ ok: false, error: err instanceof Error ? err.message : 'Не удалось удалить заметку' });
    }
  });
}
