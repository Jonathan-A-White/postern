// features/steps/todo-board.steps.tsx — runs features/todo-board.feature (mw-ev7oyy.4):
// the To do tab inside the Shell against a seeded Dexie view, no network. A bead's title reads
// "Title of <id>"; a tap on Done lands in the outbox as a close action.
import '@testing-library/react/dont-cleanup-after-each';
import { render, screen, cleanup, within, waitFor, act, fireEvent } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterAll, expect, vi } from 'vitest';
import { thawClock } from '../../tests/support/freeze-clock';
import { loadFeature, describeFeature } from '@amiceli/vitest-cucumber';
import { Shell } from '../../src/cockpit/Shell';
import { TodoScreen } from '../../src/cockpit/TodoScreen';
import { forgetTaps } from '../../src/cockpit/oneTap';
import { db } from '../../src/data/db';
import { outboxRepo, viewRepo } from '../../src/data/repositories';
import { forgetOutboxState } from '../../src/services/outbox';
import { currentToasts, dismissAllToasts } from '../../src/ui/toastStore';
import { NOT_SAVED } from '../../src/ui/writeFailed';
import { settlePhone } from '../../tests/support/empty-phone';
import { fixtureView } from '../../tests/support/cockpit-fixture';
import type { BeadDetail, ViewBead } from '../../src/model/view';

let now = Date.now();
let beads: ViewBead[] = [];
let viewSeq: number | undefined;
const notes = new Map<string, string>();

function beadIn(id: string, extra: Partial<ViewBead>): ViewBead {
  const template = fixtureView(now).beads[0];
  return { ...template, id, title: `Title of ${id}`, type: 'task', status: 'open', parent: undefined, labels: [], waits: [], done_earlier: 0, closed: '', created: new Date(now - 3_600_000).toISOString(), ...extra };
}

async function save(): Promise<void> {
  await viewRepo.save({ plaintext: JSON.stringify({ ...fixtureView(now), needs: [], beads, ...(viewSeq !== undefined ? { seq: viewSeq } : {}) }), written_at: new Date(now).toISOString(), source: 'live', fetchedAt: now });
}

async function fresh(): Promise<void> {
  cleanup();
  now = Date.now();
  beads = [];
  viewSeq = undefined;
  notes.clear();
  forgetTaps();
  dismissAllToasts();
  await settlePhone();
  forgetOutboxState();
  await Promise.all([db.settings.clear(), db.view.clear(), db.answers.clear(), db.messages.clear(), db.beadDetails.clear(), db.outbox.clear(), db.events.clear()]);
  localStorage.clear();
  window.history.replaceState(null, '', '/?v=todo');
}

/** A card's round check, named for a screen reader 'Done: <title>' (mw-ev7oyy.14). */
const DONE = /^Done: /;
const title = (id: string) => `Title of ${id}`;
const cardTitled = async (text: string) => (await screen.findByText(text)).closest('[data-testid="todo-card"]') as HTMLElement;
const card = async (id: string) => (await screen.findByText(title(id))).closest('[data-testid="todo-card"]') as HTMLElement;

/** A board laid out on a 300 px column per list and a 90 px card every 100 px: jsdom has no layout, and a drag asks where things lie. */
const COLUMN = 320;
function layOut(): void {
  const rect = (left: number, top: number, width: number, height: number) => ({ left, top, right: left + width, bottom: top + height, width, height, x: left, y: top, toJSON: () => ({}) }) as DOMRect;
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    const column = this.closest('[data-list]') as HTMLElement | null;
    const columns = Array.from(document.querySelectorAll('[data-list]'));
    if (this.dataset.list !== undefined) return rect(columns.indexOf(this) * COLUMN, 0, 300, 600);
    if (this.dataset.card !== undefined && column) return rect(columns.indexOf(column) * COLUMN, 40 + Array.from(column.querySelectorAll('[data-card]')).indexOf(this) * 100, 300, 90);
    return rect(0, 0, 0, 0);
  });
}

/** A mouse drag from the middle of a card to a point, as the pointer events a browser sends. */
async function dragCard(name: string, to: { x: number; y: number }): Promise<void> {
  const from = (await card(name.replace('Title of ', ''))).getBoundingClientRect();
  const start = { clientX: from.left + 150, clientY: from.top + 45 };
  const pointer = { pointerId: 1, pointerType: 'mouse', button: 0, isPrimary: true };
  await act(async () => {
    fireEvent.pointerDown(await card(name.replace('Title of ', '')), { ...pointer, ...start });
  });
  await act(async () => {
    fireEvent.pointerMove(window, { ...pointer, clientX: start.clientX + 12, clientY: start.clientY + 12 });
  });
  await act(async () => {
    fireEvent.pointerMove(window, { ...pointer, clientX: to.x, clientY: to.y });
  });
  await act(async () => {
    fireEvent.pointerUp(window, { ...pointer, clientX: to.x, clientY: to.y });
  });
}

const namesIn = (column: HTMLElement) =>
  within(column)
    .getAllByTestId('todo-card')
    .map((el) => el.querySelector('button[title="Turn the card over"] span, p span')?.textContent ?? el.textContent);

afterAll(() => {
  vi.restoreAllMocks();
  cleanup();
  window.history.pushState({}, '', '/');
});

const feature = await loadFeature('features/todo-board.feature');

describeFeature(feature, ({ Scenario, BeforeEachScenario, AfterEachScenario }) => {
  BeforeEachScenario(async () => {
    vi.restoreAllMocks();
    await fresh();
  });
  AfterEachScenario(thawClock);


  const secondList = (_c: unknown, list: string) => {
    const older = new Date(now - 86_400_000).toISOString();
    beads.push(beadIn(list, { type: 'epic', labels: ['hitl'], created: older }), beadIn(`${list}.1`, { parent: list, labels: ['hitl', 'hitl:todo'], created: older }));
  };
  const listNamed = async (name: string) => screen.findByRole('region', { name });
  const outboxActions = async () => (await db.outbox.toArray()).map((row) => row.payload.action);
  const waits = (expected: object) => async () => {
    await waitFor(async () => expect(await outboxActions()).toEqual([expected]));
  };
  const pendingIn = (el: HTMLElement) => within(el).queryByTestId('pending-mark');
  const ordered = async (_c: unknown, list: string, first: string, second: string) => {
    const column = await listNamed(list);
    await waitFor(() => expect(namesIn(column)).toEqual([first, second]));
    return column;
  };
  const queuedRow = async (action: object, extra: object) => {
    await db.outbox.add({ kind: 'action', bead: (action as { bead: string }).bead, payload: { action }, created: now - 200_000, attempts: 1, clientId: 'x', ...(extra as object) } as never);
  };

  const aList = (_c: unknown, list: string) => {
    beads.push(
      beadIn(list, { type: 'epic', labels: ['hitl'] }),
      beadIn(`${list}.1`, { parent: list, labels: ['hitl', 'hitl:todo'], created: new Date(now - 7_200_000).toISOString() }),
      beadIn(`${list}.2`, { parent: list, labels: ['hitl', 'hitl:todo'] }),
      beadIn(`${list}.3`, { parent: list, labels: ['hitl', 'hitl:todo'], status: 'closed', closed: new Date(now).toISOString() }),
      beadIn(`${list}.4`, { parent: list, labels: ['hitl'] }),
    );
  };
  const noTodos = () => {
    beads.push(beadIn('mw-factory', { type: 'epic' }), beadIn('mw-factory.1', { parent: 'mw-factory' }));
  };
  const hasNotes = (_c: unknown, id: string, text: string) => {
    const full = text.replaceAll('\\n', '\n');
    notes.set(id, full);
    // the view carries the notes' first 280 runes as the bead's summary, the whole of them only in the bead's detail
    const bead = beads.find((b) => b.id === id);
    if (bead) bead.summary = [...full].slice(0, 280).join('');
  };
  const tabOpens = async () => {
    await save();
    // Later starts folded; the scenarios here are about the cards in the list columns, so it is opened first (the rows are in todo-rows.feature)
    if (!localStorage.getItem('postern.todo.folds')) localStorage.setItem('postern.todo.folds', JSON.stringify({ later: true }));
    for (const [id, description] of notes) {
      const bead = beads.find((b) => b.id === id) as ViewBead;
      const detail: BeadDetail = { v: 2, ...bead, blocks: [], children: [], description, acceptance: '', comments: [{ at: new Date(now).toISOString(), author: 'mayor', text: 'Waiting on you.' }] };
      await db.beadDetails.put({ id, plaintext: JSON.stringify(detail), fetchedAt: now });
    }
    render(
      <Shell route={{ view: 'todo' }}>
        <TodoScreen />
      </Shell>,
    );
  };
  const tapDone = async (_c: unknown, name: string) => {
    const el = await card(name.replace('Title of ', ''));
    await userEvent.click(within(el).getByRole('button', { name: DONE }));
  };
  const countIs = async (_c: unknown, count: number) => {
    const nav = await screen.findByRole('navigation', { name: 'Places' });
    await waitFor(() => expect(within(nav).getByRole('link', { name: /To do/ })).toHaveTextContent(String(count)));
  };

  Scenario('mw-ev7oyy.4 AC-2: To do shows each list as a column of its open cards and counts them on the tab', ({ Given, When, Then, And }) => {
    Given('a view with a list {string} holding two open cards, a closed card and a card that is not a to do', aList);
    When('the To do tab opens', tabOpens);
    Then('the board has a column titled {string} holding {string} and {string}', async (_c, list: string, one: string, two: string) => {
      const column = await screen.findByRole('region', { name: list });
      await waitFor(() => expect(within(column).getByText(one)).toBeInTheDocument());
      expect(within(column).getByText(two)).toBeInTheDocument();
      // oldest first within one priority: the card made an hour earlier leads
      const names = within(column)
        .getAllByTestId('todo-card')
        .map((el) => within(el).getByRole('button', { name: /^Title of/ }).textContent);
      expect(names).toEqual([one, two]);
    });
    And('no card named {string} or {string} is shown', (_c, a: string, b: string) => {
      expect(screen.queryByText(a)).toBeNull();
      expect(screen.queryByText(b)).toBeNull();
    });
    And('the To do tab shows the count {int}', countIs);
  });

  Scenario('mw-ev7oyy.4 AC-2: Done queues a close for that card and greys it until the view drops it', ({ Given, When, And, Then }) => {
    Given('a view with a list {string} holding two open cards, a closed card and a card that is not a to do', aList);
    When('the To do tab opens', tabOpens);
    And('he taps Done on {string}', tapDone);
    Then('a close action for {string} waits in the outbox', async (_c, bead: string) => {
      await waitFor(async () => expect(await db.outbox.toArray()).toMatchObject([{ kind: 'action', bead, payload: { action: { action: 'close', bead } } }]));
    });
    And('the card {string} says {string} and offers no Done button', async (_c, name: string, words: string) => {
      const el = await card(name.replace('Title of ', ''));
      await waitFor(() => expect(within(el).getByText(words)).toBeInTheDocument());
      expect(within(el).queryByRole('button', { name: DONE })).toBeNull();
      expect(el.className).toMatch(/opacity-/);
    });
    And('the card {string} still offers Done', async (_c, name: string) => {
      const el = await card(name.replace('Title of ', ''));
      expect(within(el).getByRole('button', { name: DONE })).toBeEnabled();
    });
    When('a newer view arrives without {string}', async (_c, id: string) => {
      beads = beads.filter((b) => b.id !== id);
      now += 5_000;
      await act(async () => save());
    });
    Then('no card named {string} is shown', async (_c, name: string) => {
      await waitFor(() => expect(screen.queryByText(name)).toBeNull());
    });
  });

  Scenario('mw-ev7oyy.4 AC-6: a tap on a card turns it over to its back, and Back turns it again', ({ Given, When, And, Then }) => {
    Given('a view with a list {string} holding two open cards, a closed card and a card that is not a to do', aList);
    And('the card {string} has the notes {string}', hasNotes);
    When('the To do tab opens', tabOpens);
    And('he taps the card {string}', async (_c, name: string) => {
      await userEvent.click(await screen.findByRole('button', { name }));
    });
    Then('the back of the card shows the notes {string} and a link to the bead {string}', async (_c, words: string, id: string) => {
      const back = await screen.findByRole('group', { name: 'Back of Title of mw-list.1' });
      await waitFor(() => expect(within(back).getAllByText(new RegExp(words)).length).toBeGreaterThan(0));
      expect(within(back).getAllByRole('link', { name: id })[0]).toHaveAttribute('href', `?v=bead&id=${id}`);
      expect(within(back).getByText('Waiting on you.')).toBeInTheDocument();
    });
    When('he taps Back on the card', async () => {
      await userEvent.click(await screen.findByRole('button', { name: 'Back' }));
    });
    Then('the board shows the front of {string} again', async (_c, name: string) => {
      expect(await screen.findByRole('button', { name })).toBeInTheDocument();
      expect(screen.queryByRole('group', { name: /^Back of/ })).toBeNull();
    });
  });

  Scenario('mw-ev7oyy.4: with nothing on any list the board says so', ({ Given, When, Then, And }) => {
    Given('a view with no to do cards', noTodos);
    When('the To do tab opens', tabOpens);
    Then('the board says {string}', async (_c, words: string) => {
      expect(await screen.findByText(words)).toBeInTheDocument();
    });
    And('the To do tab shows no count', async () => {
      const nav = await screen.findByRole('navigation', { name: 'Places' });
      expect(within(nav).getByRole('link', { name: /To do/ })).toHaveTextContent(/^To do$/);
    });
  });

  Scenario("mw-ev7oyy.7 AC-1: Add a card at a list's foot shows it at once, pending, and queues a todo_add", ({ Given, When, And, Then }) => {
    Given('a view with a list {string} holding two open cards, a closed card and a card that is not a to do', aList);
    When('the To do tab opens', tabOpens);
    And('he adds the card {string} at the foot of the list {string}', async (_c, title: string, list: string) => {
      const column = await listNamed(list);
      await userEvent.click(within(column).getByRole('button', { name: 'Add a card' }));
      await userEvent.type(within(column).getByLabelText('Title of the new card'), title);
      await userEvent.click(within(column).getByRole('button', { name: 'Add' }));
    });
    Then('a todo_add for the list {string} titled {string} waits in the outbox', async (_c, list: string, title: string) => {
      await waitFor(async () => expect(await outboxActions()).toEqual([{ action: 'todo_add', list, title }]));
    });
    And('the list {string} ends with the pending card {string}', async (_c, list: string, title: string) => {
      const column = await listNamed(list);
      await waitFor(() => expect(within(column).getAllByTestId('todo-card').at(-1)).toHaveTextContent(title));
      expect(pendingIn(within(column).getAllByTestId('todo-card').at(-1) as HTMLElement)).not.toBeNull();
    });
  });

  Scenario("mw-ev7oyy.7 AC-1: Edit on a card's back saves its title, shown at once and pending, as a todo_edit", ({ Given, When, And, Then }) => {
    Given('a view with a list {string} holding two open cards, a closed card and a card that is not a to do', aList);
    And('the card {string} has the notes {string}', hasNotes);
    When('the To do tab opens', tabOpens);
    And('he taps the card {string}', async (_c, name: string) => {
      await userEvent.click(await screen.findByRole('button', { name }));
    });
    And('he taps Edit on the card, changes the title to {string} and saves', async (_c, title: string) => {
      const edit = await screen.findByRole('button', { name: 'Edit' });
      await waitFor(() => expect(edit).toBeEnabled());
      await userEvent.click(edit);
      const field = await screen.findByLabelText('Title');
      await userEvent.clear(field);
      await userEvent.type(field, title);
      await userEvent.click(screen.getByRole('button', { name: 'Save' }));
    });
    Then('a todo_edit for {string} with the title {string} and no notes waits in the outbox', async (_c, bead: string, title: string) => {
      await waitFor(async () => expect(await outboxActions()).toEqual([{ action: 'todo_edit', bead, title }]));
    });
    And('the card {string} is pending', async (_c, title: string) => {
      const el = await cardTitled(title);
      await waitFor(() => expect(pendingIn(el)).not.toBeNull());
    });
  });

  Scenario('mw-ev7oyy.7 AC-1: Dragging a card above another reorders the list at once and queues a todo_move', ({ Given, When, And, Then }) => {
    Given('a view with a list {string} holding two open cards, a closed card and a card that is not a to do', aList);
    When('the To do tab opens', tabOpens);
    And('he drags the card {string} above the card {string}', async (_c, moved: string, above: string) => {
      await screen.findByText(moved);
      layOut();
      const target = (await card(above.replace('Title of ', ''))).getBoundingClientRect();
      await dragCard(moved, { x: target.left + 150, y: target.top + 5 });
    });
    Then('a todo_move for {string} before {string} waits in the outbox', (_c, bead: string, before: string) => waits({ action: 'todo_move', bead, before })());
    And('the list {string} shows {string} then {string}, the first pending', async (_c, list: string, first: string, second: string) => {
      const column = await ordered(_c, list, first, second);
      const [one, two] = within(column).getAllByTestId('todo-card');
      expect(pendingIn(one)).not.toBeNull();
      expect(pendingIn(two)).toBeNull();
    });
  });

  Scenario('mw-ev7oyy.7 AC-1: Dragging a card onto another list moves it there and names the list', ({ Given, When, And, Then }) => {
    Given('a view with a list {string} holding two open cards, a closed card and a card that is not a to do', aList);
    And('a second list {string} holding one open card', secondList);
    When('the To do tab opens', tabOpens);
    And('he drags the card {string} onto the foot of the list {string}', async (_c, moved: string) => {
      await screen.findByText(moved);
      layOut();
      await dragCard(moved, { x: COLUMN + 150, y: 580 });
    });
    Then('a todo_move for {string} to the list {string} after {string} waits in the outbox', (_c, bead: string, list: string, after: string) => waits({ action: 'todo_move', bead, list, after })());
    And('the list {string} shows {string} then {string}', (_c, list: string, first: string, second: string) => void ordered(_c, list, first, second));
    And('the list {string} shows only {string}', async (_c, list: string, only: string) => {
      const column = await listNamed(list);
      await waitFor(() => expect(namesIn(column)).toEqual([only]));
    });
  });

  Scenario("mw-ev7oyy.7 AC-1: Move down on a card's back is the keyboard's way to reorder", ({ Given, When, And, Then }) => {
    Given('a view with a list {string} holding two open cards, a closed card and a card that is not a to do', aList);
    When('the To do tab opens', tabOpens);
    And('he taps the card {string}', async (_c, name: string) => {
      await userEvent.click(await screen.findByRole('button', { name }));
    });
    And('he taps Move down on the card', async () => {
      await userEvent.click(await screen.findByRole('button', { name: 'Move down' }));
    });
    Then('a todo_move for {string} after {string} waits in the outbox', (_c, bead: string, after: string) => waits({ action: 'todo_move', bead, after })());
  });

  Scenario('mw-ev7oyy.7 AC-1: A change the Mayor never echoes is rolled back with a short note', ({ Given, When, And, Then }) => {
    Given('a view with a list {string} holding two open cards, a closed card and a card that is not a to do', aList);
    And('a move of {string} before {string} that went three minutes ago and was never echoed', async (_c, bead: string, before: string) => {
      await queuedRow({ action: 'todo_move', bead, before }, { state: 'sent', txid: `direct:${'c'.repeat(64)}`, sentAt: now - 180_000 });
    });
    When('the To do tab opens', tabOpens);
    Then('the list {string} shows {string} then {string}, neither pending', async (_c, list: string, first: string, second: string) => {
      const column = await ordered(_c, list, first, second);
      for (const el of within(column).getAllByTestId('todo-card')) expect(pendingIn(el)).toBeNull();
    });
    And('a note says the move was not done', async () => {
      await waitFor(() => expect(screen.getByTestId('refused-note')).toHaveTextContent('Moving “Title of mw-list.2” was not done'));
    });
  });

  Scenario('mw-ev7oyy.7 AC-1: A change stays pending until the view has reached its echo', ({ Given, When, And, Then }) => {
    Given('a view with a list {string} holding two open cards, a closed card and a card that is not a to do', aList);
    And('an edit of {string} to {string} that went and was echoed at seq 9, the view being at seq 5', async (_c, bead: string, title: string) => {
      viewSeq = 5;
      const txid = `direct:${'d'.repeat(64)}`;
      await queuedRow({ action: 'todo_edit', bead, title }, { state: 'acked', txid, sentAt: now - 1_000 });
      await db.events.put({ seq: 9, ts: '', kind: 'action_applied', bead, actor: 'mw', from: '', to: '', detail: txid, lane: 'normal' });
    });
    When('the To do tab opens', tabOpens);
    Then('the card {string} is pending', async (_c, title: string) => {
      const el = await cardTitled(title);
      await waitFor(() => expect(pendingIn(el)).not.toBeNull());
    });
    When('a newer view at seq 9 arrives with {string} titled {string}', async (_c, bead: string, title: string) => {
      beads = beads.map((b) => (b.id === bead ? { ...b, title } : b));
      viewSeq = 9;
      now += 5_000;
      await act(async () => save());
    });
    Then('the card {string} is not pending', async (_c, title: string) => {
      const el = await cardTitled(title);
      await waitFor(() => expect(pendingIn(el)).toBeNull());
    });
  });

  // mw-ev7oyy.9: the due time, in the phone's zone (the suite runs at TZ=UTC), counted from the test's own clock.
  const pad2 = (n: number) => String(n).padStart(2, '0');
  const dayAt = (days: number, hour: number, minute: number) => {
    const at = new Date(now);
    at.setDate(at.getDate() + days);
    at.setHours(hour, minute, 0, 0);
    return at;
  };
  const inputValue = (at: Date) => `${at.getFullYear()}-${pad2(at.getMonth() + 1)}-${pad2(at.getDate())}T${pad2(at.getHours())}:${pad2(at.getMinutes())}`;
  const dueOf = (id: string, at: Date) => {
    beads = beads.map((b) => (b.id === id ? { ...b, todo_due: at.toISOString() } : b));
  };
  const dueTomorrowAt9 = (_c: unknown, id: string) => dueOf(id, dayAt(1, 9, 0));
  const fellDueYesterday = (_c: unknown, id: string) => dueOf(id, dayAt(-1, 18, 30));
  const dueLine = async (name: string) => within(await card(name.replace('Title of ', ''))).queryByTestId('due');
  const dueInDays = (_c: unknown, id: string, days: string) => dueOf(id, dayAt(Number(days), 9, 0));
  const saysDue = (overdue: boolean) => async (_c: unknown, name: string, words: string) => {
    await waitFor(async () => expect(await dueLine(name)).toHaveTextContent(words));
    expect(await dueLine(name)).toHaveAttribute('data-past', String(overdue));
  };
  const tapCard = async (_c: unknown, name: string) => {
    await userEvent.click(await screen.findByRole('button', { name }));
  };
  const tapBack = async () => {
    await userEvent.click(await screen.findByRole('button', { name: 'Back' }));
  };
  const menuOf = async (list: string) => within(await listNamed(list)).getByRole('button', { name: 'List menu' });
  const order = async (list: string, expected: string[]) => {
    const column = await listNamed(list);
    await waitFor(() => expect(namesIn(column)).toEqual(expected));
  };
  const orderStep = async (_c: unknown, list: string, one: string, two: string, three: string) => order(list, [one, two, three]);
  const chooseSort = (item: string) => async (_c: unknown, list: string) => {
    await userEvent.click(await menuOf(list));
    await userEvent.click(await screen.findByRole('menuitem', { name: item }));
  };

  Scenario('mw-ev7oyy.15 AC-2: a card says in words when it is due or overdue, and is never red', ({ Given, And, When, Then }) => {
    Given('a view with a list {string} holding two open cards, a closed card and a card that is not a to do', aList);
    And('the card {string} is due tomorrow at 9:00', dueTomorrowAt9);
    And('the card {string} fell due yesterday at 18:30', fellDueYesterday);
    When('the To do tab opens', tabOpens);
    Then('the card {string} says {string} and is not overdue', saysDue(false));
    And('the card {string} says {string} and is overdue', saysDue(true));
    And("neither card's due line is red", async () => {
      for (const name of ['Title of mw-list.1', 'Title of mw-list.2']) expect(((await dueLine(name)) as HTMLElement).className).not.toMatch(/danger/);
    });
  });

  Scenario("mw-ev7oyy.9 AC-2: the Due field on a card's back sets the due time as a todo_edit, shown at once and pending", ({ Given, When, And, Then }) => {
    const picked = () => dayAt(1, 17, 0);
    Given('a view with a list {string} holding two open cards, a closed card and a card that is not a to do', aList);
    When('the To do tab opens', tabOpens);
    And('he taps the card {string}', tapCard);
    Then('Set due is not offered until a time is picked', async () => {
      await screen.findByLabelText('Due');
      await waitFor(() => expect(screen.getByLabelText('Due')).toHaveValue(''));
      expect(screen.getByRole('button', { name: 'Set due' })).toBeDisabled();
      expect(screen.queryByRole('button', { name: 'Clear due' })).toBeNull();
    });
    When('he picks tomorrow at 17:00 as the due time and taps Set due', async () => {
      fireEvent.change(await screen.findByLabelText('Due'), { target: { value: inputValue(picked()) } });
      await userEvent.click(await screen.findByRole('button', { name: 'Set due' }));
    });
    Then('a todo_edit for {string} with that due time and nothing else waits in the outbox', (_c, bead: string) => waits({ action: 'todo_edit', bead, due: picked().toISOString() })());
    When('he taps Back on the card', tapBack);
    Then('the card {string} says {string} and is not overdue', saysDue(false));
    And('the card {string} is pending', async (_c, title: string) => {
      const el = await cardTitled(title);
      await waitFor(() => expect(pendingIn(el)).not.toBeNull());
    });
  });

  Scenario('mw-ev7oyy.9 AC-2: Clear due on the back sends an empty due and takes the time off the card', ({ Given, When, And, Then }) => {
    Given('a view with a list {string} holding two open cards, a closed card and a card that is not a to do', aList);
    And('the card {string} is due tomorrow at 9:00', dueTomorrowAt9);
    When('the To do tab opens', tabOpens);
    And('he taps the card {string}', tapCard);
    And('he taps Clear due on the card', async () => {
      await userEvent.click(await screen.findByRole('button', { name: 'Clear due' }));
    });
    Then('a todo_edit for {string} with an empty due and nothing else waits in the outbox', (_c, bead: string) => waits({ action: 'todo_edit', bead, due: '' })());
    When('he taps Back on the card', tapBack);
    Then('the card {string} shows no due time', async (_c, name: string) => {
      await card(name.replace('Title of ', ''));
      expect(await dueLine(name)).toBeNull();
    });
  });

  Scenario("mw-ev7oyy.9 AC-1: a list's menu sorts its cards by due, the earliest first and the undated last, and puts the order back", ({ Given, When, And, Then }) => {
    Given('a view with a list {string} holding two open cards, a closed card and a card that is not a to do', aList);
    And('the card {string} is due in 5 days at 9:00', (_c, id: string) => dueInDays(_c, id, '5'));
    And('the card {string} is due in 4 days at 9:00', (_c, id: string) => dueInDays(_c, id, '4'));
    And('a card {string} with no due time, made last', (_c, id: string) => {
      beads.push(beadIn(id, { parent: 'mw-list', labels: ['hitl', 'hitl:todo'], created: new Date(now).toISOString() }));
    });
    When('the To do tab opens', tabOpens);
    Then('the list {string} shows {string}, {string} then {string}', orderStep);
    When('he chooses Sort by due in the menu of the list {string}', chooseSort('Sort by due'));
    Then('the list {string} now reads {string}, {string} then {string}', orderStep);
    And('a card in the list {string} cannot be moved up or down while it is sorted by due', async () => {
      await userEvent.click(await screen.findByRole('button', { name: 'Title of mw-list.1' }));
      await screen.findByRole('button', { name: 'Move up' });
      await waitFor(() => expect(screen.getByRole('button', { name: 'Move up' })).toBeDisabled());
      expect(screen.getByRole('button', { name: 'Move down' })).toBeDisabled();
      await tapBack();
    });
    When('he chooses Sort by my order in the menu of the list {string}', chooseSort('Sort by my order'));
    Then('the list {string} is back to {string}, {string} then {string}', orderStep);
  });

  // mw-ev7oyy.15: the star, and the float.
  const starOf = async (name: string) => within(await card(name.replace('Title of ', ''))).findByRole('button', { name: new RegExp(`^(Mark important|Clear important): ${name}$`) });
  const starOffers = (label: string) => async (_c: unknown, name: string) => {
    await waitFor(async () => expect(await starOf(name)).toHaveAccessibleName(`${label}: ${name}`));
  };
  const tapStar = async (_c: unknown, name: string) => {
    await userEvent.click(await starOf(name));
  };
  const madeLast = (id: string, extra: Partial<ViewBead>) => beads.push(beadIn(id, { parent: 'mw-list', labels: ['hitl', 'hitl:todo'], created: new Date(now).toISOString(), ...extra }));

  Scenario('mw-ev7oyy.15 AC-1: the star on a card marks it important with one tap and a second tap clears it', ({ Given, When, And, Then }) => {
    Given('a view with a list {string} holding two open cards, a closed card and a card that is not a to do', aList);
    When('the To do tab opens', tabOpens);
    And('he taps the star on {string}', tapStar);
    Then('a todo_edit for {string} marking it important and nothing else waits in the outbox', (_c, bead: string) => waits({ action: 'todo_edit', bead, important: true })());
    And('the star on {string} now offers to clear it', starOffers('Clear important'));
    And('the card {string} is pending', async (_c, title: string) => {
      const el = await cardTitled(title);
      await waitFor(() => expect(pendingIn(el)).not.toBeNull());
    });
    When('he taps the star on {string}', tapStar);
    Then('the outbox holds the todo_edit marking {string} important, then one clearing it', async (_c, bead: string) => {
      await waitFor(async () =>
        expect(await outboxActions()).toEqual([
          { action: 'todo_edit', bead, important: true },
          { action: 'todo_edit', bead, important: false },
        ]),
      );
    });
  });

  Scenario('mw-ev7oyy.15 AC-1: a card the view says is important shows its star filled, and it survives a reload', ({ Given, When, And, Then }) => {
    Given('a view with a list {string} holding two open cards, a closed card and a card that is not a to do', aList);
    And('the card {string} is important in the view', (_c, id: string) => {
      beads = beads.map((b) => (b.id === id ? { ...b, todo_important: true } : b));
    });
    When('the To do tab opens', tabOpens);
    Then('the star on {string} offers to clear it', starOffers('Clear important'));
    And('the star on {string} offers to mark it important', starOffers('Mark important'));
  });

  Scenario('mw-ev7oyy.15 AC-3: a card due within 48 hours or overdue floats up, soonest first, then the important ones, then the rest', ({ Given, And, When, Then }) => {
    Given('a view with a list {string} holding two open cards, a closed card and a card that is not a to do', aList);
    And('a card {string} that is important, made last', (_c, id: string) => madeLast(id, { todo_important: true }));
    And('a card {string} due tomorrow at 9:00, made last', (_c, id: string) => madeLast(id, { todo_due: dayAt(1, 9, 0).toISOString() }));
    And('a card {string} that fell due yesterday at 18:30, made last', (_c, id: string) => madeLast(id, { todo_due: dayAt(-1, 18, 30).toISOString() }));
    And('a card {string} due in 5 days at 9:00, made last', (_c, id: string) => madeLast(id, { todo_due: dayAt(5, 9, 0).toISOString() }));
    When('the To do tab opens', tabOpens);
    Then('the list {string} reads in order {string}, {string}, {string}, {string}, {string} then {string}', async (_c, list: string, ...expected: string[]) => {
      const column = await listNamed(list);
      await waitFor(() => expect(namesIn(column)).toEqual(expected));
    });
  });

  // mw-ev7oyy.12: link chips on a card's front, from the Open: line of its notes.
  const SAME_GIVEN = 'a view with a list {string} holding two open cards, a closed card and a card that is not a to do';
  const longNotesEnding = (_c: unknown, id: string, line: string) => hasNotes(_c, id, `${'Chapter notes for the class, written long. '.repeat(10)}\\n\\n${line}`);
  const chipsOf = (el: HTMLElement) =>
    within(el)
      .queryAllByRole('link')
      .filter((link) => link.dataset.testid !== 'card-listen')
      .map((link) => link.textContent);
  const wordsOf = (...names: string[]) => names;
  const chipsShown = (name: string, ...expected: string[]) =>
    async () => {
      const el = await card(name.replace('Title of ', ''));
      await waitFor(() => expect(chipsOf(el)).toEqual(expected));
    };
  const tapChip = async (_c: unknown, chip: string, name: string) => {
    const el = await card(name.replace('Title of ', ''));
    await userEvent.click(await within(el).findByRole('link', { name: chip }));
  };
  const chipOpens = (target: string | null) => async (_c: unknown, chip: string, url: string) => {
    await screen.findByRole('link', { name: chip });
    await waitFor(() => {
      const link = screen.getByRole('link', { name: chip });
      expect(link).toHaveAttribute('href', url);
      if (target) expect(link).toHaveAttribute('target', target);
      else expect(link).not.toHaveAttribute('target');
    });
  };

  Scenario('mw-ev7oyy.12 AC-1: a card whose notes end in an Open: line shows a chip for each link, and a tap opens the link, not the back', ({ Given, When, And, Then }) => {
    Given(SAME_GIVEN, aList);
    And('the card {string} has the notes {string}', hasNotes);
    When('the To do tab opens', tabOpens);
    Then('the card {string} shows the chips {string} and {string} under its title', async (_c, name: string, one: string, two: string) => chipsShown(name, one, two)());
    And('the card {string} has the chip links named {string} and {string}', async (_c, name: string, one: string, two: string) => {
      const el = await card(name.replace('Title of ', ''));
      expect(within(el).getByRole('link', { name: one })).toBeInTheDocument();
      expect(within(el).getByRole('link', { name: two })).toBeInTheDocument();
      // under the title: after the title's button in the card
      const order = Array.from(el.querySelectorAll('button, a')).map((node) => node.textContent);
      expect(order.indexOf('Kindle')).toBeGreaterThan(order.findIndex((text) => text?.startsWith('Title of')));
    });
    When('he taps the chip {string} on the card {string}', tapChip);
    Then('the chip {string} opens {string} in a new tab', chipOpens('_blank'));
    And('the chip {string} opens {string} in the same tab', chipOpens(null));
    And('the card {string} is still on its front, not done, with nothing waiting in the outbox', async (_c, name: string) => {
      const el = await card(name.replace('Title of ', ''));
      expect(screen.queryByRole('group', { name: /^Back of/ })).toBeNull();
      expect(within(el).getByRole('button', { name: DONE })).toBeEnabled();
      expect(await db.outbox.count()).toBe(0);
    });
  });

  Scenario('mw-ev7oyy.12 AC-1: a card with no Open: line shows no chips', ({ Given, When, And, Then }) => {
    Given(SAME_GIVEN, aList);
    And('the card {string} has the notes {string}', hasNotes);
    When('the To do tab opens', tabOpens);
    Then('the card {string} shows no chips', async (_c, name: string) => {
      const el = await card(name.replace('Title of ', ''));
      await within(el).findByRole('button', { name: DONE });
      expect(chipsOf(el)).toEqual([]);
    });
  });

  Scenario('mw-ev7oyy.12 AC-1: an Open: line of five links shows the first four', ({ Given, When, And, Then }) => {
    Given(SAME_GIVEN, aList);
    And('the card {string} has the notes {string}', hasNotes);
    When('the To do tab opens', tabOpens);
    Then('the card {string} shows the chips {string}, {string}, {string} and {string} under its title', async (_c, name: string, ...chips: string[]) => chipsShown(name, ...wordsOf(...chips))());
  });

  Scenario("mw-ev7oyy.12 AC-1: an Open: line past the view's short summary of the notes still shows its chips", ({ Given, When, And, Then }) => {
    Given(SAME_GIVEN, aList);
    And("the card {string} has long notes, longer than the view's summary, ending {string}", longNotesEnding);
    When('the To do tab opens', tabOpens);
    Then('the card {string} shows the chips {string} and {string} under its title', async (_c, name: string, one: string, two: string) => chipsShown(name, one, two)());
  });

  Scenario("mw-ev7oyy.12 AC-6: a tel: chip opens in the same tab, for the phone's dialer", ({ Given, When, And, Then }) => {
    Given(SAME_GIVEN, aList);
    And('the card {string} has the notes {string}', hasNotes);
    When('the To do tab opens', tabOpens);
    Then('the chip {string} opens {string} in the same tab', chipOpens(null));
  });

  Scenario("mw-ev7oyy.17 AC-2: a card with an Open: line per book names each chip's book, and its back shows each line whole", ({ Given, When, And, Then }) => {
    Given(SAME_GIVEN, aList);
    And('the card {string} has the notes {string}', hasNotes);
    When('the To do tab opens', tabOpens);
    Then('the card {string} shows the chips {string}, {string}, {string} and {string} under its title', async (_c, name: string, ...chips: string[]) => chipsShown(name, ...wordsOf(...chips))());
    And('the chip {string} opens {string} in the same tab', chipOpens(null));
    And('the chip {string} opens {string} in a new tab', chipOpens('_blank'));
    When('he taps the card {string}', async (_c, name: string) => {
      await userEvent.click(await screen.findByRole('button', { name }));
    });
    Then('the back of the card shows the lines {string} and {string}, each book beside its own links', async (_c, one: string, two: string) => {
      const back = await screen.findByRole('group', { name: 'Back of Title of mw-list.1' });
      // the notes as Markdown: each Open: line keeps its book's name before its own two links (the card's back and the bead page share the renderer)
      await waitFor(() => expect(back.textContent?.replace(/\s+/g, ' ')).toContain(one));
      expect(back.textContent?.replace(/\s+/g, ' ')).toContain(two);
      expect(within(back).getAllByRole('link', { name: 'Audible' }).map((link) => link.getAttribute('href'))).toEqual(['https://www.audible.com/pd/B0CC36V9KG', 'https://www.audible.com/pd/B07ZJYQWXR']);
    });
  });
  // mw-ev7oyy.22: a Text button on a card's front, from the Text: line of its notes.
  const textButton = (el: HTMLElement) => within(el).queryByTestId('card-text');
  const textOpens = async (_c: unknown, name: string, href: string) => {
    await waitFor(() => {
      const link = screen.getByRole('link', { name });
      expect(link).toHaveAttribute('data-testid', 'card-text');
      expect(link).toHaveAttribute('href', href);
      expect(link).not.toHaveAttribute('target');
    });
  };

  Scenario('mw-ev7oyy.22 AC-1: a card whose notes have a Text: line shows a Text button that opens his texting app to the person with the message filled in', ({ Given, When, And, Then }) => {
    Given(SAME_GIVEN, aList);
    And('the card {string} has the notes {string}', hasNotes);
    When('the To do tab opens', tabOpens);
    Then('the card {string} shows a Text button named {string} under its title', async (_c, name: string, button: string) => {
      const el = await card(name.replace('Title of ', ''));
      await waitFor(() => expect(textButton(el)).toHaveTextContent(button));
      expect(within(el).getByRole('link', { name: button })).toBe(textButton(el));
      const order = Array.from(el.querySelectorAll('button, a')).map((node) => node.textContent);
      expect(order.indexOf(button)).toBeGreaterThan(order.findIndex((text) => text?.startsWith('Title of')));
    });
    And('the Text button {string} opens {string} in the same tab', textOpens);
    When('he taps the Text button {string} on the card {string}', async (_c, button: string, name: string) => {
      const el = await card(name.replace('Title of ', ''));
      await userEvent.click(within(el).getByRole('link', { name: button }));
    });
    Then('the card {string} is still on its front, not done, with nothing waiting in the outbox', async (_c, name: string) => {
      const el = await card(name.replace('Title of ', ''));
      expect(screen.queryByRole('group', { name: /^Back of/ })).toBeNull();
      expect(within(el).getByRole('button', { name: DONE })).toBeEnabled();
      expect(await db.outbox.count()).toBe(0);
    });
  });

  Scenario('mw-ev7oyy.22 AC-1: a Text: line with no number opens his texting app with the message only, for him to pick the person', ({ Given, When, And, Then }) => {
    Given(SAME_GIVEN, aList);
    And('the card {string} has the notes {string}', hasNotes);
    When('the To do tab opens', tabOpens);
    Then('the Text button {string} opens {string} in the same tab', textOpens);
  });

  Scenario('mw-ev7oyy.22 AC-2: a card with no Text: line shows no Text button', ({ Given, When, And, Then }) => {
    Given(SAME_GIVEN, aList);
    And('the card {string} has the notes {string}', hasNotes);
    When('the To do tab opens', tabOpens);
    Then('the card {string} shows the chip {string} and no Text button', async (_c, name: string, chip: string) => {
      const el = await card(name.replace('Title of ', ''));
      await waitFor(() => expect(chipsOf(el)).toEqual([chip]));
      expect(textButton(el)).toBeNull();
    });
  });

  Scenario("mw-ev7oyy.22 AC-1: a Text: line past the view's short summary of the notes still shows its Text button", ({ Given, When, And, Then }) => {
    Given(SAME_GIVEN, aList);
    And("the card {string} has long notes, longer than the view's summary, ending {string}", longNotesEnding);
    When('the To do tab opens', tabOpens);
    Then('the Text button {string} opens {string} in the same tab', textOpens);
  });
  Scenario("mw-ev7oyy.23 AC-2: on Android the Text button opens Google Voice by name, not the phone's default texting app", ({ Given, When, And, Then }) => {
    Given(SAME_GIVEN, aList);
    And('the phone is an Android phone running Chrome', () => {
      vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Mobile Safari/537.36');
    });
    And('the card {string} has the notes {string}', hasNotes);
    When('the To do tab opens', tabOpens);
    Then('the card {string} shows a Text button named {string} under its title', async (_c, name: string, button: string) => {
      const el = await card(name.replace('Title of ', ''));
      await waitFor(() => expect(textButton(el)).toHaveTextContent(button));
    });
    And('the Text button {string} opens {string} in the same tab', textOpens);
  });
  Scenario('mw-ev7oyy.28 AC-2: on Android a Text button with a name and no number opens Voice itself, never the Play Store, and copies the draft', ({ Given, When, And, Then }) => {
    Given(SAME_GIVEN, aList);
    And('the phone is an Android phone running Chrome', () => {
      vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Mobile Safari/537.36');
    });
    And('the card {string} has the notes {string}', hasNotes);
    When('the To do tab opens', tabOpens);
    Then('the card {string} shows a Text button named {string} under its title', async (_c, name: string, button: string) => {
      const el = await card(name.replace('Title of ', ''));
      await waitFor(() => expect(textButton(el)).toHaveTextContent(button));
    });
    And('the Text button {string} opens {string} in the same tab', textOpens);
    When('he taps the Text button {string} on the card {string}', async (_c, button: string, name: string) => {
      dismissAllToasts();
      Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: vi.fn(async () => undefined) } });
      const el = await card(name.replace('Title of ', ''));
      const link = within(el).getByRole('link', { name: button });
      link.addEventListener('click', (event) => event.preventDefault());
      await userEvent.click(link);
    });
    Then('the clipboard holds {string} and a toast says {string}', async (_c, draft: string, words: string) => {
      await waitFor(() => expect(navigator.clipboard.writeText).toHaveBeenCalledWith(draft));
      await waitFor(() => expect(currentToasts().map((t) => t.text)).toContain(words));
      dismissAllToasts();
    });
  });
  // mw-ev7oyy.26: an Email button on a card's front, from the Email: line of its notes.
  const emailButton = (el: HTMLElement) => within(el).queryByTestId('card-email');
  const emailOpens = async (_c: unknown, name: string, href: string) => {
    await waitFor(() => {
      const link = screen.getByRole('link', { name });
      expect(link).toHaveAttribute('data-testid', 'card-email');
      expect(link).toHaveAttribute('href', href);
      expect(link).not.toHaveAttribute('target');
    });
  };
  Scenario('mw-ev7oyy.26 AC-4: a card whose notes have an Email: line shows an Email button that opens his mail app to the person with the subject and the draft filled in', ({ Given, When, And, Then }) => {
    Given(SAME_GIVEN, aList);
    And('the card {string} has the notes {string}', hasNotes);
    When('the To do tab opens', tabOpens);
    Then('the card {string} shows an Email button named {string} under its title', async (_c, name: string, button: string) => {
      const el = await card(name.replace('Title of ', ''));
      await waitFor(() => expect(emailButton(el)).toHaveTextContent(button));
      expect(within(el).getByRole('link', { name: button })).toBe(emailButton(el));
      const order = Array.from(el.querySelectorAll('button, a')).map((node) => node.textContent);
      expect(order.indexOf(button)).toBeGreaterThan(order.findIndex((text) => text?.startsWith('Title of')));
    });
    And('the Email button {string} opens {string} in the same tab', emailOpens);
    When('he taps the Email button {string} on the card {string}', async (_c, button: string, name: string) => {
      const el = await card(name.replace('Title of ', ''));
      await userEvent.click(within(el).getByRole('link', { name: button }));
    });
    Then('the card {string} is still on its front, not done, with nothing waiting in the outbox', async (_c, name: string) => {
      const el = await card(name.replace('Title of ', ''));
      expect(screen.queryByRole('group', { name: /^Back of/ })).toBeNull();
      expect(within(el).getByRole('button', { name: DONE })).toBeEnabled();
      expect(await db.outbox.count()).toBe(0);
    });
  });
  Scenario('mw-ev7oyy.26 AC-2: a card with both a Text: and an Email: line shows both buttons, Text first', ({ Given, When, And, Then }) => {
    Given(SAME_GIVEN, aList);
    And('the card {string} has the notes {string}', hasNotes);
    When('the To do tab opens', tabOpens);
    Then('the card {string} shows the buttons {string} then {string}', async (_c, name: string, first: string, second: string) => {
      const el = await card(name.replace('Title of ', ''));
      await waitFor(() => expect(emailButton(el)).not.toBeNull());
      const links = within(el).getAllByRole('link');
      expect(links.map((link) => link.textContent)).toEqual([first, second]);
      expect(links.map((link) => link.dataset.testid)).toEqual(['card-text', 'card-email']);
    });
  });
  Scenario('mw-ev7oyy.26 AC-3: an Email: line with no address shows no Email button, and the line stays as plain text on the back', ({ Given, When, And, Then }) => {
    Given(SAME_GIVEN, aList);
    And('the card {string} has the notes {string}', hasNotes);
    When('the To do tab opens', tabOpens);
    Then('the card {string} shows no Email button', async (_c, name: string) => {
      const el = await card(name.replace('Title of ', ''));
      expect(emailButton(el)).toBeNull();
    });
    When('he taps the card {string}', async (_c, name: string) => {
      await userEvent.click(await screen.findByRole('button', { name }));
    });
    Then('the back of the card shows the notes {string} and no Email button', async (_c, words: string) => {
      const back = await screen.findByRole('group', { name: 'Back of Title of mw-list.1' });
      await waitFor(() => expect(within(back).getAllByText(words).length).toBeGreaterThan(0));
      expect(emailButton(back)).toBeNull();
    });
  });
  Scenario("mw-ev7oyy.26 AC-4: an Email: line past the view's short summary of the notes still shows its Email button", ({ Given, When, And, Then }) => {
    Given(SAME_GIVEN, aList);
    And("the card {string} has long notes, longer than the view's summary, ending {string}", longNotesEnding);
    When('the To do tab opens', tabOpens);
    Then('the Email button {string} opens {string} in the same tab', emailOpens);
  });
  // mw-ev7oyy.14: a short list name, a one-row card with a round check, a hint shown till he has swiped once.
  const longList = (_c: unknown, id: string, epicTitle: string) => {
    beads.push(beadIn(id, { type: 'epic', labels: ['hitl'], title: epicTitle }), beadIn(`${id}.1`, { parent: id, labels: ['hitl', 'hitl:todo'] }));
  };
  const headerIsOneLine = async (_c: unknown, name: string) => {
    const column = await screen.findByRole('region', { name });
    const header = within(column).getByRole('heading', { level: 2 });
    expect(header).toHaveTextContent(name);
    expect(header.className).toMatch(/\btruncate\b/);
    expect(header.className).not.toMatch(/wrap-anywhere/);
  };
  Scenario('mw-ev7oyy.14 AC-1: a list whose epic has a long title is headed by its short name, the whole title on its menu', ({ Given, When, Then, And }) => {
    Given('a list {string} whose epic title is {string}', longList);
    When('the To do tab opens', tabOpens);
    Then('the board has a column named {string} whose header is one line, cut with an ellipsis', headerIsOneLine);
    And('the menu of the list {string} gives its whole title {string}', async (_c, name: string, whole: string) => {
      const column = await screen.findByRole('region', { name });
      await userEvent.click(within(column).getByRole('button', { name: 'List menu' }));
      expect(within(await screen.findByRole('menu', { name: 'List menu' })).getByText(whole)).toBeInTheDocument();
    });
  });

  Scenario('mw-ev7oyy.14 AC-1: a list whose epic has a todo_name is headed by that name', ({ Given, When, Then, And }) => {
    Given('a list {string} whose epic title is {string}', longList);
    And('the epic {string} has the todo_name {string}', (_c, id: string, name: string) => {
      (beads.find((b) => b.id === id) as ViewBead).todo_name = name;
    });
    When('the To do tab opens', tabOpens);
    Then('the board has a column named {string} whose header is one line, cut with an ellipsis', headerIsOneLine);
  });

  Scenario('mw-ev7oyy.14 AC-2: a card is one row with a small round check named Done and its title, and a tap on the check does what Done did', ({ Given, When, Then, And }) => {
    Given(SAME_GIVEN, aList);
    When('the To do tab opens', tabOpens);
    Then('the card {string} has the round check {string} and no button named just Done', async (_c, name: string, check: string) => {
      const el = await card(name.replace('Title of ', ''));
      const round = await within(el).findByRole('button', { name: check });
      expect(round.className).toMatch(/rounded-full/);
      expect(within(el).queryByRole('button', { name: 'Done' })).toBeNull();
    });
    When('he taps the round check of the card {string}', tapDone);
    Then('a close action for {string} waits in the outbox', async (_c, bead: string) => {
      await waitFor(async () => expect(await db.outbox.toArray()).toMatchObject([{ kind: 'action', bead, payload: { action: { action: 'close', bead } } }]));
    });
    And('the card {string} says {string} and offers no Done button', async (_c, name: string, words: string) => {
      const el = await card(name.replace('Title of ', ''));
      await waitFor(() => expect(within(el).getByText(words)).toBeInTheDocument());
      expect(within(el).queryByRole('button', { name: DONE })).toBeNull();
      expect(el.className).toMatch(/opacity-/);
    });
    And('the card {string} still offers Done', async (_c, name: string) => {
      const el = await card(name.replace('Title of ', ''));
      expect(within(el).getByRole('button', { name: DONE })).toBeEnabled();
    });
  });

  const HINT = 'Swipe sideways for the next list. Hold a card to move it.';
  Scenario('mw-ev7oyy.14 AC-1: the swipe hint shows until he has swiped once, and then not again', ({ Given, When, Then, And }) => {
    Given(SAME_GIVEN, aList);
    And('a second list {string} holding one open card', secondList);
    When('the To do tab opens', tabOpens);
    Then('the board hints {string}', async (_c, words: string) => {
      expect(words).toBe(HINT);
      expect(await screen.findByText(HINT)).toBeInTheDocument();
    });
    When('he swipes the lists sideways', async () => {
      const lists = await screen.findByTestId('todo-lists');
      await act(async () => {
        lists.scrollLeft = 300;
        fireEvent.scroll(lists);
      });
    });
    Then('the board shows no swipe hint', async () => {
      await waitFor(() => expect(screen.queryByText(HINT)).toBeNull());
    });
    When('the To do tab is opened again', async () => {
      cleanup();
      render(
        <Shell route={{ view: 'todo' }}>
          <TodoScreen />
        </Shell>,
      );
      await screen.findByTestId('todo-lists');
    });
    Then('the board still shows no swipe hint', async () => {
      await screen.findByTestId('todo-lists');
      expect(screen.queryByText(HINT)).toBeNull();
    });
  });

  // mw-ev7oyy.24: a Listen in Audible button on a card's front, from audible-kit.
  const LISTEN = 'Listen in Audible';
  const listenButton = (el: HTMLElement) => within(el).queryByTestId('card-listen');
  const listenParams = async () => {
    return waitFor(() => {
      const link = screen.getByRole('link', { name: LISTEN });
      expect(link).toHaveAttribute('data-testid', 'card-listen');
      expect(link).toHaveAttribute('target', '_blank');
      return { link, url: new URL(link.getAttribute('href') ?? '') };
    });
  };
  const listenShown = async (_c: unknown, name: string) => {
    const el = await card(name.replace('Title of ', ''));
    await waitFor(() => expect(listenButton(el)).toHaveTextContent(LISTEN));
    expect(within(el).getByRole('link', { name: LISTEN })).toBe(listenButton(el));
    const order = Array.from(el.querySelectorAll('button, a')).map((node) => node.textContent);
    expect(order.indexOf(LISTEN)).toBeGreaterThan(order.findIndex((text) => text?.startsWith('Title of')));
  };

  Scenario('mw-ev7oyy.24 AC-1: a card whose notes have an Audible: line shows a Listen in Audible button that opens the book in the Audible app', ({ Given, When, And, Then }) => {
    Given(SAME_GIVEN, aList);
    And('the card {string} has the notes {string}', hasNotes);
    When('the To do tab opens', tabOpens);
    Then('the card {string} shows a Listen in Audible button under its title', listenShown);
    And('the Listen in Audible button opens Audible\'s link for the book {string} in a new tab', async (_c, asin: string) => {
      await waitFor(async () => {
        const { url } = await listenParams();
        expect(url.origin + url.pathname).toBe('https://audible.smart.link/aexglzp2n');
        expect(url.searchParams.get('asin')).toBe(asin);
        expect(url.searchParams.has('position_from_start')).toBe(false);
      });
    });
    When('he taps the Listen in Audible button on the card {string}', async (_c, name: string) => {
      const el = await card(name.replace('Title of ', ''));
      el.addEventListener('click', (event) => event.preventDefault());
      await userEvent.click(within(el).getByRole('link', { name: LISTEN }));
    });
    Then('the card {string} is still on its front, not done, with nothing waiting in the outbox', async (_c, name: string) => {
      const el = await card(name.replace('Title of ', ''));
      expect(screen.queryByRole('group', { name: /^Back of/ })).toBeNull();
      expect(within(el).getByRole('button', { name: DONE })).toBeEnabled();
      expect(await db.outbox.count()).toBe(0);
    });
  });

  Scenario('mw-ev7oyy.24 AC-1: a card whose notes link to audible.com/pd/ shows a Listen in Audible button, and one without shows none', ({ Given, When, And, Then }) => {
    Given(SAME_GIVEN, aList);
    And('the card {string} has the notes {string}', hasNotes);
    And('the card {string} also has the notes {string}', hasNotes);
    When('the To do tab opens', tabOpens);
    Then('the card {string} shows the chips {string} under its title', async (_c, name: string, chip: string) => chipsShown(name, chip)());
    And('the Listen in Audible button opens Audible\'s link for the book {string} in a new tab', async (_c, asin: string) => {
      await waitFor(async () => expect((await listenParams()).url.searchParams.get('asin')).toBe(asin));
    });
    And('the card {string} shows no Listen in Audible button', async (_c, name: string) => {
      const el = await card(name.replace('Title of ', ''));
      await waitFor(() => expect(within(el).getByRole('link', { name: 'Open in Call Dad' })).toBeInTheDocument());
      expect(listenButton(el)).toBeNull();
    });
  });

  Scenario('mw-ev7oyy.24 AC-4: a Listen: Luke 15 line opens The Word of Promise at the start of the chapter, stamped with the time of the tap', ({ Given, When, And, Then }) => {
    Given(SAME_GIVEN, aList);
    And('the card {string} has the notes {string}', hasNotes);
    When('the To do tab opens', tabOpens);
    Then('the card {string} shows a Listen in Audible button under its title', listenShown);
    And('the Listen in Audible button opens The Word of Promise {string} at {int} milliseconds', async (_c, asin: string, ms: number) => {
      await waitFor(async () => {
        const { url } = await listenParams();
        expect(url.searchParams.get('asin')).toBe(asin);
        expect(url.searchParams.get('position_from_start')).toBe(String(ms));
        expect(url.searchParams.get('content_delivery_type')).toBe('MultiPartBook');
      });
    });
    let before = 0;
    When('he taps the Listen in Audible button on the card {string}', async (_c, name: string) => {
      const el = await card(name.replace('Title of ', ''));
      el.addEventListener('click', (event) => event.preventDefault());
      before = Date.now();
      await userEvent.click(within(el).getByRole('link', { name: LISTEN }));
    });
    Then('the Listen in Audible link carries the time of the tap', async () => {
      const stamped = Number((await listenParams()).url.searchParams.get('annotation_time_utc'));
      expect(stamped).toBeGreaterThanOrEqual(before);
      expect(stamped).toBeLessThanOrEqual(Date.now());
    });
  });

  Scenario('mw-ev7oyy.24 AC-5: a Listen: line names a chapter of any Audible book, opened at its start', ({ Given, When, And, Then }) => {
    Given(SAME_GIVEN, aList);
    And('the card {string} has the notes {string}', hasNotes);
    When('the To do tab opens', tabOpens);
    Then('the card {string} shows a Listen in Audible button under its title', listenShown);
    And('the Listen in Audible button opens the single-part book {string} at {int} milliseconds', async (_c, asin: string, ms: number) => {
      await waitFor(async () => {
        const { url } = await listenParams();
        expect(url.searchParams.get('asin')).toBe(asin);
        expect(url.searchParams.get('position_from_start')).toBe(String(ms));
        expect(url.searchParams.get('content_delivery_type')).toBe('SinglePartBook');
      });
    });
  });

  Scenario("mw-ev7oyy.24 AC-1: an Audible: line past the view's short summary of the notes still shows its button", ({ Given, When, And, Then }) => {
    Given(SAME_GIVEN, aList);
    And("the card {string} has long notes, longer than the view's summary, ending {string}", longNotesEnding);
    When('the To do tab opens', tabOpens);
    Then('the Listen in Audible button opens Audible\'s link for the book {string} in a new tab', async (_c, asin: string) => {
      await waitFor(async () => expect((await listenParams()).url.searchParams.get('asin')).toBe(asin));
    });
  });

  // mw-ev7oyy.32: Add to Google Calendar and Download .ics on a card, from the When: line of its notes.
  const calendarTap = (el: HTMLElement) => within(el).queryByTestId('card-calendar');
  const icsTap = (el: HTMLElement) => within(el).queryByTestId('card-ics');
  const googleOpens = async (_c: unknown, name: string, start: string, end: string, id: string) => {
    await waitFor(() => {
      const link = screen.getByRole('link', { name: 'Add to Google Calendar' });
      const url = new URL(link.getAttribute('href') ?? '');
      expect(url.origin + url.pathname).toBe('https://calendar.google.com/calendar/render');
      expect(url.searchParams.get('action')).toBe('TEMPLATE');
      expect(url.searchParams.get('text')).toBe(name);
      expect(url.searchParams.get('dates')).toBe(`${start}/${end}`);
      expect(url.searchParams.get('details')).toContain(id);
      expect(url.searchParams.get('details')).toContain(`${window.location.origin}/?v=bead&id=${id}`);
      expect(link).toHaveAttribute('target', '_blank');
    });
  };
  const icsSaves = async (_c: unknown, file: string, start: string, end: string, name: string, id: string) => {
    await waitFor(() => {
      const link = screen.getByRole('link', { name: 'Download .ics' });
      expect(link).toHaveAttribute('download', file);
      const href = link.getAttribute('href') ?? '';
      expect(href.startsWith('data:text/calendar')).toBe(true);
      const lines = decodeURIComponent(href.slice(href.indexOf(',') + 1)).split('\r\n');
      expect(lines).toContain(`DTSTART:${start}`);
      expect(lines).toContain(`DTEND:${end}`);
      expect(lines).toContain(`SUMMARY:${name}`);
      expect(lines.find((line) => line.startsWith('DESCRIPTION:'))).toContain(id);
    });
  };
  Scenario('mw-ev7oyy.32 AC-1: a card whose notes have a When: line shows Add to Google Calendar and Download .ics, in floating local time', ({ Given, When, And, Then }) => {
    Given(SAME_GIVEN, aList);
    And('the card {string} has the notes {string}', hasNotes);
    When('the To do tab opens', tabOpens);
    Then('the card {string} shows the calendar taps {string} then {string} under its title', async (_c, name: string, first: string, second: string) => {
      const el = await card(name.replace('Title of ', ''));
      await waitFor(() => expect(calendarTap(el)).not.toBeNull());
      const links = within(el).getAllByRole('link');
      expect(links.map((link) => link.textContent)).toEqual([first, second]);
      const order = Array.from(el.querySelectorAll('button, a')).map((node) => node.textContent);
      expect(order.indexOf(first)).toBeGreaterThan(order.findIndex((text) => text?.startsWith('Title of')));
    });
    And("the Add to Google Calendar tap opens Google's new event for {string} from {string} to {string} naming the bead {string} in a new tab", googleOpens);
    And('the Download .ics tap saves {string} as a calendar from {string} to {string} titled {string} naming the bead {string}', icsSaves);
  });
  Scenario('mw-ev7oyy.32 AC-1: a card with no When: line shows neither calendar tap', ({ Given, When, And, Then }) => {
    Given(SAME_GIVEN, aList);
    And('the card {string} has the notes {string}', hasNotes);
    When('the To do tab opens', tabOpens);
    Then('the card {string} shows no calendar taps and no note about a When: line', async (_c, name: string) => {
      const el = await card(name.replace('Title of ', ''));
      expect(calendarTap(el)).toBeNull();
      expect(icsTap(el)).toBeNull();
      expect(within(el).queryByTestId('card-when-note')).toBeNull();
    });
  });
  Scenario('mw-ev7oyy.32 AC-3: a When: line with a bad date shows neither calendar tap and a one-line note', ({ Given, When, And, Then }) => {
    Given(SAME_GIVEN, aList);
    And('the card {string} has the notes {string}', hasNotes);
    When('the To do tab opens', tabOpens);
    Then('the card {string} shows no calendar taps but a note that the When: line did not read', async (_c, name: string) => {
      const el = await card(name.replace('Title of ', ''));
      await waitFor(() => expect(within(el).getByTestId('card-when-note')).toHaveTextContent(/When: line did not read/));
      expect(calendarTap(el)).toBeNull();
      expect(icsTap(el)).toBeNull();
    });
  });
  Scenario('mw-ev7oyy.32 AC-4: the back of the card shows the same two calendar taps', ({ Given, When, And, Then }) => {
    Given(SAME_GIVEN, aList);
    And('the card {string} has the notes {string}', hasNotes);
    When('the To do tab opens', tabOpens);
    And('he taps the card {string}', tapCard);
    Then('the back of the card shows the calendar taps {string} then {string}, the first ending at {string}', async (_c, first: string, second: string, end: string) => {
      const back = await screen.findByRole('group', { name: 'Back of Title of mw-list.1' });
      await waitFor(() => expect(calendarTap(back)).not.toBeNull());
      expect(within(back).getAllByRole('link').filter((link) => link.dataset.testid === 'card-calendar' || link.dataset.testid === 'card-ics').map((link) => link.textContent)).toEqual([first, second]);
      expect(new URL(calendarTap(back)!.getAttribute('href') ?? '').searchParams.get('dates')).toBe(`20261023T073000/${end}`);
    });
  });
  Scenario("mw-ev7oyy.32 AC-4: a When: line past the view's short summary of the notes still shows its calendar taps", ({ Given, When, And, Then }) => {
    Given(SAME_GIVEN, aList);
    And("the card {string} has long notes, longer than the view's summary, ending {string}", longNotesEnding);
    When('the To do tab opens', tabOpens);
    Then("the Add to Google Calendar tap opens Google's new event for {string} from {string} to {string} naming the bead {string} in a new tab", googleOpens);
  });

  // mw-06ggew.147: a write the phone's database refuses is said, and what he typed is kept.
  let refuse: (error: Error) => void;
  let writes: { mock: { calls: unknown[] } };
  const phoneHolds = () => {
    const write = new Promise<number>((_resolve, reject) => {
      refuse = reject;
    });
    writes = vi.spyOn(outboxRepo, 'add').mockImplementationOnce(() => write);
  };
  const phoneRefuses = () => {
    vi.spyOn(outboxRepo, 'add').mockRejectedValueOnce(new Error('QuotaExceededError'));
  };
  const refusesHeld = async () => {
    // jsdom leaves the focus on a disabled box: put it elsewhere, or coming back would not be seen
    screen.queryAllByRole('button', { name: 'List menu' })[0]?.focus();
    await act(async () => refuse(new Error('QuotaExceededError')));
  };
  const heldIsUnderWay = () => waitFor(() => expect(writes.mock.calls).toHaveLength(1));
  const saysNotSaved = async () => {
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent(NOT_SAVED));
  };
  const nothingQueued = async () => expect(await db.outbox.count()).toBe(0);
  const newCardBox = () => screen.getByLabelText('Title of the new card');
  const formButton = (name: string) => screen.getByRole('button', { name });

  Scenario("mw-06ggew.154 AC-1: a Done the phone refuses to write is said as not saved, with none of the error's words", ({ Given, When, And, Then }) => {
    Given('a view with a list {string} holding two open cards, a closed card and a card that is not a to do', aList);
    And('the phone refuses the next write', phoneRefuses);
    When('the To do tab opens', tabOpens);
    And('he taps Done on {string}', tapDone);
    Then("one toast says the change was not saved, with none of the error's words", async () => {
      await waitFor(() => expect(currentToasts()).not.toEqual([]));
      expect(currentToasts()).toEqual([expect.objectContaining({ tone: 'error', text: NOT_SAVED })]);
    });
    And('nothing waits in the outbox', nothingQueued);
    And('the card {string} offers Done again', async (_c, name: string) => {
      const el = await card(name.replace('Title of ', ''));
      await waitFor(() => expect(within(el).getByRole('button', { name: DONE })).toBeEnabled());
    });
  });

  Scenario('mw-06ggew.147 AC-1: a card he adds stays in its box when the phone refuses to write it', ({ Given, When, And, Then }) => {
    Given('a view with a list {string} holding two open cards, a closed card and a card that is not a to do', aList);
    And('the phone holds the next write', phoneHolds);
    When('the To do tab opens', tabOpens);
    And('he types {string} at the foot of the list {string} and taps Add', async (_c, title: string, list: string) => {
      const column = await listNamed(list);
      await userEvent.click(within(column).getByRole('button', { name: 'Add a card' }));
      await userEvent.type(newCardBox(), title);
      await userEvent.click(formButton('Add'));
      await heldIsUnderWay();
    });
    Then("the new card's box and its Add and Cancel buttons are disabled", () => {
      expect(newCardBox()).toBeDisabled();
      expect(formButton('Add')).toBeDisabled();
      expect(formButton('Cancel')).toBeDisabled();
    });
    And('a second tap on Add writes nothing', async () => {
      await userEvent.click(formButton('Add'));
      expect(writes.mock.calls).toHaveLength(1);
    });
    When('the phone refuses the held write', refusesHeld);
    Then('the board says the change was not saved', saysNotSaved);
    And("the new card's box still holds {string} with the cursor in it", (_c, title: string) => {
      expect(newCardBox()).toHaveValue(title);
      expect(newCardBox()).toBeEnabled();
      expect(newCardBox()).toHaveFocus();
    });
    When('he taps Add again', async () => {
      await userEvent.click(formButton('Add'));
    });
    Then('a todo_add for the list {string} titled {string} waits in the outbox', async (_c, list: string, title: string) => {
      await waitFor(async () => expect(await outboxActions()).toEqual([{ action: 'todo_add', list, title }]));
    });
    And('the list {string} shows the card {string} once', async (_c, list: string, title: string) => {
      const column = await listNamed(list);
      await waitFor(() => expect(within(column).getAllByText(title)).toHaveLength(1));
      expect(screen.queryByLabelText('Title of the new card')).toBeNull();
    });
    And('the board no longer says the change was not saved', () => {
      expect(screen.queryByText(NOT_SAVED)).toBeNull();
    });
  });

  Scenario('mw-06ggew.147 AC-2: an edited title and notes stay in the form when the phone refuses to write them', ({ Given, When, And, Then }) => {
    Given('a view with a list {string} holding two open cards, a closed card and a card that is not a to do', aList);
    And('the card {string} has the notes {string}', hasNotes);
    And('the phone holds the next write', phoneHolds);
    When('the To do tab opens', tabOpens);
    And('he edits {string} to the title {string} with the notes {string} and taps Save', async (_c, name: string, title: string, text: string) => {
      await userEvent.click(await screen.findByRole('button', { name }));
      const edit = await screen.findByRole('button', { name: 'Edit' });
      await waitFor(() => expect(edit).toBeEnabled());
      await userEvent.click(edit);
      await userEvent.clear(screen.getByLabelText('Title'));
      await userEvent.type(screen.getByLabelText('Title'), title);
      await userEvent.clear(screen.getByLabelText('Notes'));
      await userEvent.type(screen.getByLabelText('Notes'), text);
      await userEvent.click(formButton('Save'));
      await heldIsUnderWay();
    });
    Then('the Title, the Notes, Save and Cancel are disabled', () => {
      expect(screen.getByLabelText('Title')).toBeDisabled();
      expect(screen.getByLabelText('Notes')).toBeDisabled();
      expect(formButton('Save')).toBeDisabled();
      expect(formButton('Cancel')).toBeDisabled();
    });
    And('a second tap on Save writes nothing', async () => {
      await userEvent.click(formButton('Save'));
      expect(writes.mock.calls).toHaveLength(1);
    });
    When('the phone refuses the held write', refusesHeld);
    Then('the board says the change was not saved', saysNotSaved);
    And('the form still holds {string} and {string} with the cursor in the Title box', (_c, title: string, text: string) => {
      expect(screen.getByLabelText('Title')).toHaveValue(title);
      expect(screen.getByLabelText('Notes')).toHaveValue(text);
      expect(screen.getByLabelText('Title')).toBeEnabled();
      expect(screen.getByLabelText('Title')).toHaveFocus();
    });
    When('he taps Save again', async () => {
      await userEvent.click(formButton('Save'));
    });
    Then('a todo_edit for {string} with the title {string} and the notes {string} waits in the outbox', async (_c, bead: string, title: string, text: string) => {
      await waitFor(async () => expect(await outboxActions()).toEqual([{ action: 'todo_edit', bead, title, notes: text }]));
    });
    And('the edit form is closed', async () => {
      await waitFor(() => expect(screen.queryByRole('form', { name: /^Edit / })).toBeNull());
    });
  });

  Scenario('mw-06ggew.147 AC-3: a move the phone refuses to write is said', ({ Given, When, And, Then }) => {
    Given('a view with a list {string} holding two open cards, a closed card and a card that is not a to do', aList);
    And('the phone refuses the next write', phoneRefuses);
    When('the To do tab opens', tabOpens);
    And('he taps the card {string}', tapCard);
    And('he taps Move down on the card', async () => {
      await userEvent.click(await screen.findByRole('button', { name: 'Move down' }));
    });
    Then('the board says the change was not saved', saysNotSaved);
    And('nothing waits in the outbox', nothingQueued);
  });

  Scenario('mw-06ggew.147 AC-3: a due time the phone refuses to write is said', ({ Given, When, And, Then }) => {
    Given('a view with a list {string} holding two open cards, a closed card and a card that is not a to do', aList);
    And('the phone refuses the next write', phoneRefuses);
    When('the To do tab opens', tabOpens);
    And('he taps the card {string}', tapCard);
    And('he picks tomorrow at 17:00 as the due time and taps Set due', async () => {
      fireEvent.change(await screen.findByLabelText('Due'), { target: { value: inputValue(dayAt(1, 17, 0)) } });
      await userEvent.click(await screen.findByRole('button', { name: 'Set due' }));
    });
    Then('the board says the change was not saved', saysNotSaved);
    And('nothing waits in the outbox', nothingQueued);
  });

  Scenario('mw-06ggew.147: a due time he clears stays in its field when the phone refuses the write', ({ Given, When, And, Then }) => {
    Given('a view with a list {string} holding two open cards, a closed card and a card that is not a to do', aList);
    And('the card {string} is due tomorrow at 9:00', dueTomorrowAt9);
    And('the phone refuses the next write', phoneRefuses);
    When('the To do tab opens', tabOpens);
    And('he taps the card {string}', tapCard);
    And('he taps Clear due on the card', async () => {
      await userEvent.click(await screen.findByRole('button', { name: 'Clear due' }));
    });
    Then('the board says the change was not saved', saysNotSaved);
    And('the Due field still shows tomorrow at 9:00', () => {
      expect(screen.getByLabelText('Due')).toHaveValue(inputValue(dayAt(1, 9, 0)));
    });
  });

  Scenario('mw-06ggew.147: a change refused after he has left To do is said in a toast', ({ Given, When, And, Then }) => {
    Given('a view with a list {string} holding two open cards, a closed card and a card that is not a to do', aList);
    And('the phone holds the next write', phoneHolds);
    When('the To do tab opens', tabOpens);
    And('he taps the star on {string}', async (_c, name: string) => {
      await tapStar(_c, name);
      await heldIsUnderWay();
    });
    And('he leaves To do', () => {
      dismissAllToasts();
      cleanup();
    });
    And('the phone refuses the held write', refusesHeld);
    Then('a toast says the change to {string} was not saved', async (_c, name: string) => {
      await waitFor(() => expect(currentToasts().map((toast) => toast.text)).toContain(`“${name}”: ${NOT_SAVED}`));
    });
  });
});
