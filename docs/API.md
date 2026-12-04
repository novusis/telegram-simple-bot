# Rubber API v1

The bot and the Unity client exchange plain JSON over a single endpoint:

```
POST /api/v1/rpc
Content-Type: application/json
```

HTTPS protects the traffic. The signed launch token in the `a` field
authorises the player. The endpoint is served by `web/web_server.py` on the
same origin as the game, because the client takes the origin from the page
address.

| Side  | Code                                                          |
|-------|---------------------------------------------------------------|
| Bot   | `web/game_api.py` (`GameApi`), route in `web/web_server.py`   |
| Unity | `Assets/Scripts/Net/Api/RubberApi.cs`, `ApiModels.cs`         |

A request body that is not a JSON object gets HTTP 400 with
`{"v": 1, "id": 0, "ok": false, "e": "bad_json"}`. A body over 16 KiB gets
HTTP 413. Every other request gets HTTP 200 with a response message, including
errors.

## Messages

Request:

```json
{"v": 1, "id": 7, "m": "score.submit", "a": "<launch token>", "p": {"score": 120}}
```

- `v`: protocol version (1).
- `id`: request number. The response echoes it, and the client rejects a mismatch.
- `m`: method name.
- `a`: the signed launch token from `#rubber_launch=…`, issued by
  `web/game_launch.py` when the player presses the game button. It is valid for
  24 hours and carries `user_id` and the game message (`chat_id` + `message_id`,
  or `inline_message_id`).
- `p`: method parameters, an object.

Response:

```json
{"v": 1, "id": 7, "ok": true,  "r": { ... }}
{"v": 1, "id": 7, "ok": false, "e": "unauthorized"}
```

## Methods

| Method            | Params             | Result                                                     |
|-------------------|--------------------|------------------------------------------------------------|
| `session.get`     | `{}`               | `{"user_id": 7, "name": "Анна", "best": 120}` (best from SQLite) |
| `score.submit`    | `{"score": 1..2^31-1}` | `{"best": 120, "telegram_updated": true}`              |
| `leaderboard.get` | `{}`               | `{"scores": [Entry]}`: the Telegram table of the game message |
| `top.get`         | `{"limit": 1..50}` (default 15) | `{"scores": [Entry]}`: the bot-wide top from SQLite |

`Entry` = `{"position": 1, "name": "Анна", "score": 120, "is_self": true}`.

`score.submit` saves the best score in SQLite and sends it to Telegram with
`setGameScore`. Telegram ignores a score that is not higher than the saved one;
the call still succeeds, with `telegram_updated: false`.

## Error codes

| Code                   | Meaning                                                   |
|------------------------|-----------------------------------------------------------|
| `bad_json`             | the body is not a JSON object (HTTP 400)                  |
| `bad_version`          | `v` is not 1                                              |
| `unknown_method`       | `m` is not in the table above                             |
| `bad_params`           | `p` is not an object, or a parameter is out of range      |
| `unauthorized`         | launch token missing, forged or expired: reopen the game from Telegram |
| `invalid_score`        | `score` is not an integer in 1..2^31-1                    |
| `player_not_found`     | the user is not registered in the bot                     |
| `telegram_unavailable` | the Telegram Bot API call failed                          |
| `unavailable`          | the web server runs without the bot or the game controller |
| `internal`             | unexpected server error (logged)                          |

Client-only codes in `ApiErrors`: `network` (HTTP or transport failure, including
400/413) and `bad_response` (the JSON could not be read, or the id did not
match). After `unauthorized`, `RubberApi.IsExpired` stays true.

## Adding a method

1. Bot: write `async def name(self, context, params)` in `GameApi`, register
   it in `self.methods`, and raise `ApiError("code")` on errors.
2. Unity: add `[Serializable]` param and result classes to `ApiModels.cs`, and
   a wrapper in `RubberApi` that calls `Call("name", params, complete)`.
3. Document the method here.

## Debugging

In the Editor and in Development builds, `RubberApi` logs each call and the
response to the console (`[RubberApi] …`). The launch token is not logged.

Example call with a token copied from `#rubber_launch=…`:

```bash
curl -s https://YOUR_DOMAIN:8443/api/v1/rpc -H 'Content-Type: application/json' \
  -d '{"v":1,"id":1,"m":"leaderboard.get","a":"<token>","p":{}}'
```
