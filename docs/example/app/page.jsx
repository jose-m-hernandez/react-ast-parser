import { Fragment } from 'react';
import Link from 'next/link';
import NotesList, { NoteCard } from '../components/notes';
import { getNotes } from '../lib/notes.server';
import { Sheet, SheetContent, SheetTrigger } from '../components/ui/sheet';
import Header from '../components/Header';
import FilterBar from '../components/FilterBar';

export default function NotesPage() {
  const notes = getNotes();
  return (
    <Fragment>
      <Header title="Notes" />
      <FilterBar />
      <Sheet>
        <SheetTrigger>New note</SheetTrigger>
        <SheetContent side="right">
          <NoteCard note={notes[0]} pinned />
        </SheetContent>
      </Sheet>
      <NotesList notes={notes} />
      <Link href="/archive">Archive</Link>
    </Fragment>
  );
}
