import { useState } from 'react';
import { useSelector } from 'react-redux';
import Badge from './Badge';

export function NoteCard({ note, pinned }) {
  const [open, setOpen] = useState(false);
  return (
    <article onClick={() => setOpen(!open)}>
      {pinned && <Badge label="Pinned" />}
      {note.title}
    </article>
  );
}

function EmptyState() {
  return <p>No notes yet</p>;
}

export default function NotesList({ notes }) {
  const filter = useSelector(state => state.notes.filter);
  const [page, setPage] = useState(1);
  if (!notes.length) return <EmptyState />;
  return (
    <section data-filter={filter} data-page={page}>
      {notes.map(note => <NoteCard key={note.id} note={note} />)}
    </section>
  );
}
