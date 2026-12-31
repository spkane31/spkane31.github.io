import { createServer } from "node:http";
import { execFileSync } from "node:child_process";
import { existsSync, renameSync, statSync, writeFileSync } from "node:fs";
import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { Chess } from "../docs/assets/chess/lib/chess.mjs";
import { createReview } from "../docs/assets/chess/review-model.mjs";
import { parsePgn, readReview, scorePosition, scoreReview, stockfish } from "./chess-review.mjs";

const cache = new URL("../.chess-reviews/", import.meta.url);
const catalog = new URL("../docs/_data/chess/", import.meta.url);
const progressFile = new URL("progress.json", cache);
let progress = { games: {} };
const assets = new URL("../docs/assets/chess/", import.meta.url);
const user = "spkane31";
const api = `https://api.chess.com/pub/player/${user}/games`;
const port = 4317;
const origin = `http://127.0.0.1:${port}`;
const games = new Map();
const analyses = new Map();
let analysisQueue = Promise.resolve();

async function fetchArchive(path) {
  const response = await fetch(`${api}/${path}`, {
    headers: { "User-Agent": "ChessJournal/1.0 (https://seankane.xyz)" },
    signal: AbortSignal.timeout(20000),
  });
  if (!response.ok) throw new Error(`Chess.com returned HTTP ${response.status} for ${path}.`);
  return response.json();
}

function importGames(archive) {
  const skipped = [];
  for (const game of archive.games) {
    if (game.rules !== "chess" || !game.end_time || !game.pgn) continue;
    const id = `chess-com-${game.url.split("/").at(-1)}`;
    const perspective = game.white.username.toLowerCase() === user ? "w" : "b";
    try {
      const record = parsePgn(game.pgn, id, perspective);
      record.date = new Date(game.end_time * 1000).toISOString().slice(0, 10);
      record.source = game.url;
      record.timeControl = game.time_class === "daily" ? "Daily" : record.timeControl;
      record.summary = `${record.white} vs. ${record.black} · ${record.result}`;
      createReview(record);
      games.set(id, { record, ended: game.end_time, type: game.time_class });
    } catch (error) {
      skipped.push(`${game.url} — ${error.message}`);
    }
  }
  return skipped;
}

async function saveArchive(month, archive) {
  const skipped = importGames(archive);
  await writeFile(new URL(`${month}.json`, cache), JSON.stringify(archive));
  return skipped;
}

function listGames() {
  return [...games.values()].sort((a, b) => b.ended - a.ended).map(({ record, type }) => ({
    id: record.id, title: record.title, date: record.date, result: record.result, type,
  }));
}

async function scoreGame(record) {
  const file = new URL(`scores-${record.id}.json`, cache);
  try {
    const saved = JSON.parse(await readFile(file, "utf8"));
    if (saved.fen === record.fen && saved.moves.length === record.moves.length &&
        saved.moves.every((move, index) => move.san === record.moves[index].san)) {
      createReview(saved);
      return saved;
    }
  } catch (error) {
    if (error.code !== "ENOENT") console.warn("Ignoring invalid score cache:", error.message);
  }
  const scored = await scoreReview(structuredClone(record), 14);
  await writeFile(file, JSON.stringify(scored));
  return scored;
}

function gameScores(record) {
  if (!analyses.has(record.id)) {
    const result = analysisQueue.then(() => scoreGame(record));
    analyses.set(record.id, result);
    analysisQueue = result.catch(() => { analyses.delete(record.id); });
  }
  return analyses.get(record.id);
}

async function analyze(fen) {
  const board = new Chess(fen);
  const { child, ask } = stockfish();
  try {
    await ask(["uci"], /^uciok$/);
    return await scorePosition(ask, board, board.fen(), "", 14);
  } finally {
    child.kill();
  }
}

function exportYaml(record) {
  createReview(record);
  return execFileSync("ruby", ["-ryaml", "-rjson", "-e",
    "print YAML.dump(JSON.parse(STDIN.read))"], { input: JSON.stringify(record) });
}

function reviewFile(id) {
  const file = new URL(`${id}.yml`, catalog);
  if (["json", "yaml"].some(ext => existsSync(new URL(`${id}.${ext}`, catalog)))) {
    throw new Error(`Review ${id} already exists in another format. Rename it to .yml before editing.`);
  }
  return file;
}

function revision(file) {
  const info = statSync(file, { throwIfNoEntry: false });
  return info ? `${info.ino}:${info.mtimeMs}:${info.size}` : null;
}

function writeAtomic(file, data) {
  const temporary = new URL(`save-${process.pid}.tmp`, cache);
  writeFileSync(temporary, data);
  renameSync(temporary, file);
}

async function loadGame(id) {
  const file = reviewFile(id);
  const version = revision(file);
  const record = version ? await readReview(file) : games.get(id).record;
  if (record.id !== id) throw new Error("Review ID does not match the filename.");
  createReview(record);
  return { record, version, cursor: progress.games[id] };
}

function saveGame({ id, version, record, cursor }) {
  const game = games.get(id);
  if (!game) throw new Error("Unknown game.");
  const file = reviewFile(id);
  if (revision(file) !== version) throw new Error("The review changed on disk. Reload before editing.");
  if (record) {
    const original = game.record;
    if (record.id !== id || record.fen !== original.fen || record.moves.length !== original.moves.length ||
        record.moves.some((move, index) => move.san !== original.moves[index].san)) {
      throw new Error("The review does not match the imported game.");
    }
    writeAtomic(file, exportYaml(record));
  }
  progress.current = id;
  progress.games[id] = cursor;
  writeAtomic(progressFile, JSON.stringify(progress));
  return { version: revision(file) };
}

async function serve() {
  const template = await readFile(new URL("../docs/_tabs/chess.html", import.meta.url), "utf8");
  const review = template.slice(template.indexOf('<section id="review"'), template.indexOf('<section class="archive"'));
  const page = (await readFile(new URL("./chess-editor.html", import.meta.url), "utf8"))
    .replace("<!-- review -->", review);
  const staticFiles = {
    "/editor.mjs": new URL("./chess-editor.mjs", import.meta.url),
    "/editor.css": new URL("./chess-editor.css", import.meta.url),
  };
  const types = { css: "text/css", mjs: "text/javascript", svg: "image/svg+xml", woff2: "font/woff2" };
  createServer(async (req, res) => {
    const send = (data, type = "application/json") => {
      res.setHeader("Content-Type", type);
      res.end(type === "application/json" ? JSON.stringify(data) : data);
    };
    res.setHeader("Cache-Control", "no-store");
    if (req.headers.host !== `127.0.0.1:${port}` || (req.headers.origin && req.headers.origin !== origin)) {
      return res.writeHead(403).end();
    }
    try {
      const path = req.url;
      if (req.method === "GET") {
        if (path === "/") return send(page, "text/html; charset=utf-8");
        if (path === "/games") return send({ games: listGames(), current: progress.current });
        if (path.startsWith("/game/") && games.has(path.slice(6))) return send(await loadGame(path.slice(6)));
        if (path.startsWith("/scores/") && games.has(path.slice(8))) {
          const scored = await gameScores(games.get(path.slice(8)).record);
          return send({
            engine: scored.engine,
            evaluation: scored.evaluation,
            moves: scored.moves.map(move => move.evaluation),
          });
        }
        const asset = path.match(/^\/assets\/chess\/((?:lib\/|fonts\/|pieces\/)?[\w-]+\.(css|mjs|svg|woff2))$/);
        const file = staticFiles[path] ?? (asset && new URL(asset[1], assets));
        if (file) return send(await readFile(file), types[path.split(".").at(-1)]);
      }
      if (req.method === "POST" && req.headers["content-type"] === "application/json") {
        let body = "";
        req.setEncoding("utf8");
        for await (const chunk of req) {
          body += chunk;
          if (body.length > 2_000_000) throw new Error("Review too large.");
        }
        const data = JSON.parse(body);
        if (path === "/save") return send(saveGame(data));
        if (path === "/import" && /^\d{4}-\d{2}$/.test(data.month)) {
          const archive = await fetchArchive(data.month.replace("-", "/"));
          return send(await saveArchive(data.month, archive));
        }
        if (path === "/analyze") return send(await analyze(data.fen));
        if (path === "/export") return send(exportYaml(data), "application/yaml");
      }
      res.writeHead(404).end();
    } catch (error) {
      res.statusCode = 400;
      send({ error: error.message });
    }
  }).listen(port, "127.0.0.1", () => console.log(`Open ${origin} to review ${games.size} games.`));
}

async function main() {
  await mkdir(cache, { recursive: true });
  if (existsSync(progressFile)) progress = JSON.parse(await readFile(progressFile, "utf8"));
  for (const name of await readdir(cache)) {
    if (/^\d{4}-\d{2}\.json$/.test(name)) importGames(JSON.parse(await readFile(new URL(name, cache))));
  }
  const [command, file] = process.argv.slice(2);
  if (command === "import" && file) {
    const archive = JSON.parse(await readFile(file));
    const month = new Date(Math.max(...archive.games.map(game => game.end_time)) * 1000).toISOString().slice(0, 7);
    console.warn(...await saveArchive(month, archive));
  } else if (command === "latest" || !games.size) {
    const { archives } = await fetchArchive("archives");
    for (const url of archives.reverse()) {
      const path = url.slice(-7);
      const archive = await fetchArchive(path);
      for (const error of await saveArchive(path.replace("/", "-"), archive)) console.warn(error);
      if (listGames().some(game => game.type === "daily")) break;
    }
  }
  const latest = listGames().find(game => game.type === "daily");
  if (latest) console.log("Latest Daily game:", latest);
  if (!command) await serve();
}

main().catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});
