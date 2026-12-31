# Chess Journal

[Journal](https://seankane.xyz/chess/) · [Blog](https://seankane.xyz/)

## Review Chess.com games locally

Run `node tools/chess-studio.mjs` from the repository root and open
[the review desk](http://127.0.0.1:4317). Use Node.js 20+ and Ruby with
YAML support. Stockfish is optional for position analysis.

1. The first run fetches spkane31’s latest archives through the most recent
   completed Daily game. Choose a format and game, or select a month and
   press **Import**. Run `node tools/chess-studio.mjs latest` with the server
   stopped to refresh the latest archives. The local cache lives in `.chess-reviews/`.
2. Step through the game with the arrows or click a move. The desk saves each
   opened game to `docs/_data/chess/<id>.yml` and updates it as you edit.
   On first open it imports a draft from this browser if the file is missing.
   **Previous game** and **Next game** follow the selected format. The desk
   remembers the last game and each game's position in `.chess-reviews/progress.json`.
3. To try an alternative, step back before the move you want to replace.
   Click a piece and its destination, then keep playing to extend the line.
   With Stockfish installed, opening a game automatically scores the starting
   position and every played move at depth 14. The local cache and YAML export
   include those scores. **Analyze position** scores the current board, including
   alternative moves. Click
   **Try** to play its suggestion. **Back to game** returns to the main line.
4. Set the title and summary and choose **Open review here** on a main-line
   position to set the reader's starting point. **Download YAML** saves a
   separate copy. Run `node tools/chess-review.mjs check` before publishing.
   Commit only the reviews you want to publish and push them to `gh-pages`.

## Write a review from a PGN

1. Export a PGN for one game and import it with Node.js 20 or newer. Use `w` or `b` for your side of the board.

   ```sh
   node tools/chess-review.mjs import ~/Downloads/game.pgn keeping-f7-safe.json b
   ```

   The import brings over player details, the moves played, and their comments. Add variations in the JSON file.

2. Edit the title and summary. Add notes and, if useful, a `judgment` like `"Blunder"`. Set `focusPly` to the position the board should open on. Start at `0` and count each White or Black move.

   Put each variation on the move it replaces. You can add notes and further variations to its moves.

   ```json
   {
     "san": "Nf6",
     "judgment": "Blunder",
     "title": "Mate on f7",
     "note": "White has 4. Qxf7#.",
     "arrows": ["h5f7"],
     "variations": [
       {
         "title": "3…g6",
         "moves": [
           { "san": "g6", "note": "The pawn attacks the queen and cuts off f7." },
           { "san": "Qf3" },
           { "san": "Nf6", "note": "Now the knight blocks the queen’s line to f7." }
         ]
       }
     ]
   }
   ```

   Use standard algebraic notation for moves. Set `fen` for a custom starting position. An arrow such as `"h5f7"` runs from h5 to f7 on the board after that move.

3. With Stockfish installed, score the game and its variations.

   ```sh
   node tools/chess-review.mjs evaluate keeping-f7-safe.json 16
   ```

   Default depth is 14. Set `STOCKFISH_BIN` if Stockfish is outside your PATH. Positive scores favor White. Run this again after changing the moves.

4. Save the finished file as `docs/_data/chess/<id>.json`, using the review’s `id` for the filename. Run `node tools/chess-review.mjs check`, then push to `gh-pages` to publish. Reviews with `"example": true` appear below your games.

5. To update your rating, edit `current` in `docs/_data/chess_goal.yml`.

Run `make serve` from the repo root to preview.
