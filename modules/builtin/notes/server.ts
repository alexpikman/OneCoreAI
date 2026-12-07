import type { BuiltinModuleToolDefinition } from '../../sdk';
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

export const notesModuleTools: BuiltinModuleToolDefinition[] = [
  {
    name: 'notes_list',
    readOnly: true,
    execute: (args) => {
      const rawLimit = typeof args.limit === 'number' ? args.limit : 25;
      const limit = Math.max(1, Math.min(100, Math.floor(rawLimit)));
      const notes = listNotes()
        .slice(0, limit)
        .map((note) => ({
          id: note.id,
          title: note.title,
          updatedAt: note.updatedAt,
          preview: note.content.slice(0, 400),
        }));
      return { ok: true, count: notes.length, notes };
    },
  },
  {
    name: 'notes_create',
    readOnly: false,
    execute: (args) => {
      const note = createNote({
        title: typeof args.title === 'string' ? args.title : '',
        content: typeof args.content === 'string' ? args.content : '',
      });
      return { ok: true, note };
    },
  },
];
