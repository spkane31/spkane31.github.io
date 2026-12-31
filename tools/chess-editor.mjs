import { Chess } from "/assets/chess/lib/chess.mjs";
import { openReview, renderEvaluation } from "/assets/chess/journal.mjs";
import { moveLabel } from "/assets/chess/review-model.mjs";

const byId = id => document.getElementById(id);
const status = message => { byId("status").textContent = message; };
const board = byId("board");
const picker = byId("games");
const format = byId("format");
let games, record, review, position, activeLine, selected, suggestion;
let request = 0;
let draft;
const saves = new Map();

byId("note-text").after(byId("fields").content);
const note = byId("note");
const hint = document.createElement("p");
hint.id = "hint";
board.closest("figure").append(hint);
byId("month").value = new Date().toISOString().slice(0, 7);

async function api(path, data) {
  const response = await fetch(path, data && {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(data),
    keepalive: path === "/save",
  });
  if (!response.ok) throw new Error((await response.json()).error);
  return path === "/export" ? response.blob() : response.json();
}

function save(changed = true) {
  const current = draft;
  const id = record.id;
  current.changed ||= changed;
  current.cursor = { key: position.key, line: activeLine.positions[0].key };
  if (changed) status("Saving…");
  if (saves.has(id)) return;
  const pending = (async () => {
    while (current.cursor) {
      const { cursor, version } = current;
      const update = current.changed ? current.record : undefined;
      current.cursor = null;
      current.changed = false;
      const result = await api("/save", { id, cursor, version, record: update });
      current.version = result.version;
      if (current === draft && !current.changed) status("Saved to " + id + ".yml");
    }
  })().catch(error => {
    current.changed = true;
    if (current === draft) status("Save failed. " + error.message);
  }).finally(() => saves.delete(id));
  saves.set(id, pending);
}

async function loadScores(token) {
  if (record.engine && record.evaluation && record.moves.every(move => move.evaluation)) return;
  status("Stockfish is scoring this game…");
  try {
    const scores = await api("/scores/" + record.id);
    if (token !== request) return;
    record.engine = scores.engine;
    // Merge into the live draft so notes and variations added during analysis survive.
    for (const node of [review.root, ...review.main.positions]) {
      const score = node.ply === 0 ? scores.evaluation : scores.moves[node.ply - 1];
      node.entry.evaluation ??= score;
      node.evaluation = node.entry.evaluation;
    }
    renderEvaluation();
    save();
  } catch (error) {
    if (token === request) status("Engine scores unavailable. " + error.message);
  }
}

async function loadGame() {
  const id = picker.value;
  if (!id) return;
  const token = ++request;
  await saves.get(id);
  const data = await api("/game/" + id);
  if (token !== request) return;
  if (!data.version) {
    const legacy = localStorage.getItem(id);
    if (legacy) data.record = JSON.parse(legacy);
  }
  draft = data;
  draft.changed = !data.version;
  record = data.record;
  review = openReview(record, data.cursor?.key, data.cursor?.line, true);
  for (const field of ["title", "summary"]) byId(field).value = record[field];
  byId("download").disabled = false;
  loadScores(token);
}

function filterGames(id) {
  const filtered = games.filter(game => !format.value || game.type === format.value);
  picker.replaceChildren(...filtered.map(game => new Option(
    [game.date, game.title, game.result].join(" · "), game.id,
  )));
  if (filtered.some(game => game.id === id)) picker.value = id;
  return loadGame();
}

async function refresh() {
  const result = await api("/games");
  games = result.games;
  const types = [...new Set(games.map(game => game.type))];
  format.replaceChildren(new Option("All games", ""), ...types.map(type =>
    new Option(type[0].toUpperCase() + type.slice(1), type)));
  await filterGames(result.current ?? games.find(game => game.type === "daily")?.id);
}

function switchGame(offset) {
  picker.selectedIndex += offset;
  picker.onchange();
}

for (const [id, offset] of [["previous-game", -1], ["next-game", 1]]) {
  const link = byId(id);
  link.href = "#review";
  link.onclick = event => {
    event.preventDefault();
    switchGame(offset);
  };
}
picker.onchange = () => loadGame().catch(error => status(error.message));
format.onchange = () => filterGames(picker.value).catch(error => status(error.message));
byId("import").onsubmit = async event => {
  event.preventDefault();
  status("Importing games…");
  try {
    const skipped = await api("/import", { month: byId("month").value });
    await refresh();
    status(skipped.length ? `Skipped ${skipped.length} games` : `${games.length} games available`);
  } catch (error) {
    status(error.message);
  }
};

byId("review-grid").addEventListener("position-change", event => {
  ({ position, review, activeLine } = event.detail);
  document.querySelector(".game-navigation").hidden = picker.length < 2;
  byId("previous-game").hidden = picker.selectedIndex === 0;
  byId("next-game").hidden = picker.selectedIndex === picker.length - 1;
  save(false);
  selected = null;
  note.value = position.note ?? "";
  byId("focus").disabled = Boolean(position.line && position.line !== review.main);
  byId("focus").textContent = record.focusPly === position.ply && !byId("focus").disabled
    ? "Opening position" : "Open review here";
  byId("suggestion").hidden = true;
  byId("remove-line").hidden = activeLine === review.main;
  byId("analyze").disabled = false;
  hint.textContent = "Choose a piece, then its destination to explore a different move.";
});

note.oninput = () => {
  const target = position.entry;
  if (note.value.trim()) target.note = position.note = note.value;
  else {
    delete target.note;
    delete position.note;
  }
  save();
};

for (const field of ["title", "summary"]) {
  byId(field).oninput = event => {
    record[field] = event.target.value;
    byId("review-" + field)?.replaceChildren(record[field]);
    save();
  };
}

byId("focus").onclick = () => {
  record.focusPly = position.ply;
  byId("focus").textContent = "Opening position";
  save();
};

byId("remove-line").onclick = () => {
  if (!confirm(`Remove ${activeLine.title} and its notes and branches?`)) return;
  const fork = activeLine.start;
  const target = fork.options[0].entry;
  target.variations = target.variations.filter(line => line.moves !== activeLine.entries);
  if (!target.variations.length) delete target.variations;
  draft.changed = true;
  openReview(record, fork.key);
};

function play(move) {
  const existing = position.options.find(node => node.move.san === move.san);
  const key = [position.key, move.lan].filter(Boolean).join(".");
  if (!existing) {
    const next = position.options[0];
    if (next) {
      const target = next.entry;
      target.variations ??= [];
      target.variations.push({
        title: moveLabel({ number: next.number, move }), moves: [{ san: move.san }],
      });
    } else if (position.line !== review.main) {
      position.line.entries.push({ san: move.san });
    } else {
      status("Go back a move to explore another ending.");
      return;
    }
    draft.changed = true;
  }
  review = openReview(record, key);
}

board.onclick = event => {
  const square = event.target.closest(".square")?.dataset.square;
  if (!square) return;
  const moves = new Chess(position.fen).moves({ verbose: true });
  const choices = moves.filter(move => move.from === selected && move.to === square);
  if (choices.length === 1) return play(choices[0]);
  if (choices.length > 1) {
    const piece = prompt("Promote to queen, rook, bishop or knight (q, r, b, n)", "q");
    const move = choices.find(move => move.promotion === piece?.toLowerCase());
    if (move) play(move);
    return;
  }
  selected = selected === square ? null : square;
  const targets = moves.filter(move => move.from === selected).map(move => move.to);
  for (const tile of board.children) {
    tile.classList.toggle("selected", tile.dataset.square === selected && targets.length > 0);
    tile.classList.toggle("target", targets.includes(tile.dataset.square));
  }
};

byId("analyze").onclick = async () => {
  const node = position;
  byId("analyze").disabled = true;
  status("Analyzing…");
  try {
    const evaluation = await api("/analyze", { fen: node.fen });
    if (node !== position) return;
    node.entry.evaluation = evaluation;
    draft.changed = true;
    review = openReview(record, node.key, activeLine.positions[0].key);
    suggestion = new Chess(node.fen).moves({ verbose: true }).find(move => move.lan === evaluation.bestMove);
    if (suggestion) {
      byId("suggestion").textContent = "Try " + suggestion.san;
      byId("suggestion").hidden = false;
    }
  } catch (error) {
    status(error.message);
    byId("analyze").disabled = false;
  }
};
byId("suggestion").onclick = () => play(suggestion);

byId("download").onclick = async () => {
  try {
    const blob = await api("/export", record);
    const link = document.createElement("a");
    link.href = URL.createObjectURL(blob);
    link.download = record.id + ".yml";
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 10000);
  } catch (error) {
    status(error.message);
  }
};

refresh().catch(error => status(error.message));
