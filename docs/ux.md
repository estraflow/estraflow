# EstraFlow — UX patterns

How the EstraFlow interface works: navigation, building, validation, results and publishing.

## Navigation
- **Left rail:** Workflows (home), Editor, Templates, Connections, Use with AI, Command palette, then theme and Settings at the bottom.
- **Workflows home:** counts (live, total, connected accounts, available to AI), a 5-step **Get started** checklist (create, connect an app, run a test, publish, connect your AI), and a list showing trigger, status, last run and last edit.
- **Editor header:** back to Workflows / name / status (Draft, Live vN, Live with unpublished changes, Paused) / problems count / Use with AI / Run test / Publish / ⋯ menu.

## Building
- **New workflow** opens a trigger chooser ("How should this workflow start?"), with "ask your AI" and "start from a template" as alternatives.
- **+ after every step** opens a searchable step picker; **+ on every connection** inserts a step in between and moves later steps to the right.
- **Command palette (⌘K):** actions, every step type, and every workflow in one search.
- **`{{` autocomplete:** typing `{{` in a field lists the data from earlier steps (fields, list items, nested values, with their types).
- **Tidy up:** automatic left-to-right layout by step order, with branch paths stacked.
- **Undo/redo** (⌘Z, ⇧⌘Z) for every change, and an Undo button in the toast after deleting a step or a workflow.
- **No blocking dialogs:** destructive actions are undoable instead of asking "are you sure?".

## Validation
- Required fields are marked with *, and an empty one shows "Required" as you type.
- Steps that need setup show "⚠ needs setup" or "⚠ connect account" on the canvas and a "To fix" box in the inspector.
- The header shows "⚠ N to fix"; clicking it jumps to each problem in turn.
- Run test and Publish refuse to start while there are problems, and name the first one.
- Steps not connected to the flow are flagged as never running (a warning, not a blocker).

## Running and results
- Each step's result opens on **Summary** first: plain words (for example "the value -54000 is less than 0, so the run took the YES path"), lists shown as tables, text from AI shown as text, and a "Test mode: nothing was really sent" note on app actions. Raw output and resolved input are one tab away.

## Publishing
- **Publish** opens a checklist: how it starts (with the form link, webhook URL or email address), setup problems (blocking), accounts, the last test result (a warning if there is none or it failed), which apps it writes to, and AI availability.
- After publishing, the status becomes **Live vN**. Edits create a new draft version ("unpublished changes") and are published as "Publish changes". Pause and Resume are in the ⋯ menu.

## Keyboard
⌘K palette · / search steps · ⌘↵ run test · ⌘Z / ⇧⌘Z undo/redo · Del delete · ⌘D duplicate step · ⇧T tidy · ⇧1 fit · ? shortcuts · Esc close.
