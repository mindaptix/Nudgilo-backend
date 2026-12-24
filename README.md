# Nudgilo backend

This Node.js service persists Nudgilo’s one-off reminders and prepares the schedule and audio for the mobile app. Flutter loads and saves reminders through this API.

## Run locally

Use Node.js 24 or newer. SQLite is built into Node.js, so there are no npm dependencies to install.

```sh
cd backend
cp .env.example .env
npm start
```

Set `OPENAI_API_KEY` in `.env` to enable transcription, AI parsing, and MP3 synthesis. Manual scheduling works without the key. The server defaults to `127.0.0.1:3000` and saves reminders and generated audio to `data/reminders.sqlite`. For testing from a phone, set `HOST=0.0.0.0` and a private `NUDGILO_API_TOKEN`, then use the development machine's LAN address. Send `Authorization: Bearer <token>` on API calls other than health. The token grants access to this single user's reminder database. Use HTTPS and per-user authentication before exposing a multi-user service.

## API

All routes use the `/api/v1` prefix.

| Method and route | Purpose |
| --- | --- |
| `GET /health` | Server health |
| `POST /reminders` | Save one reminder or an array of up to ten reminders atomically |
| `GET /reminders` | List all saved reminders |
| `GET /reminders/due` | List active reminders whose alert time has arrived |
| `GET /reminders/:id` | Retrieve one reminder |
| `PATCH /reminders/:id` | Set `status` to `upcoming`, `acknowledged`, `done`, `missed`, or `snoozed`. For snooze, include `snoozeMinutes` |
| `DELETE /reminders/:id` | Delete a reminder and its cached audio |
| `POST /voice/transcribe` | Upload up to 10 MiB of raw M4A, MP3, WAV, WebM, or Ogg audio with its audio Content-Type. Returns `transcript` |
| `POST /voice/parse` | Send JSON with `command` and `timeZone`. Returns reminder drafts or a clarification. With `supportsRepeat: true`, drafts include `schedule` (`once`, `weekdays`, `weekends`, `allDays`, `custom`) and ISO `daysOfWeek` |
| `POST /auth/delete-account` | Send `email` and `password`. Permanently deletes the account with its sessions and reminders |
| `GET /reminders/:id/audio` | Generate and cache an MP3 for a saved voice reminder, or retrieve the cached MP3 |

### Create a spoken reminder

```sh
curl http://127.0.0.1:3000/api/v1/reminders \
  -H 'Content-Type: application/json' \
  -d '{"title":"Call Mom","timeZone":"Asia/Kolkata","localDateTime":"2030-05-10T18:30"}'
```

Use the user's IANA time zone and a future local date and time with minute precision. The response contains `eventAt` and `nudgeAt` in UTC. The lead time defaults to zero, so the alert is due at the selected time. You can send `leadMinutes` for an early alert or `alertStyle: "notification"` for a notification without generated audio.

### Run Flutter

The Android emulator uses `http://10.0.2.2:3000` by default. The iOS simulator uses `http://127.0.0.1:3000`. For a physical phone on the same network, set the server’s host and token as above, then launch a debug build from the project root with your server address and development token.

```sh
flutter run --dart-define=NUDGILO_API_URL=http://192.168.1.20:3000 \
  --dart-define=NUDGILO_API_TOKEN=your-development-token
```

Use **Record command** in the voice sheet to grant microphone access on Android or iOS. Flutter uploads recorded commands for transcription when recording stops. Users can type commands, review drafts, and confirm before saving. The manual form accepts a date and time and works without an OpenAI key.

Try saying “At 10 AM I have to go to the office. Remind me to take my charger, earphones, and lunch.” Confirm **Set alarm** after reviewing the date, time, and spoken message. If 10 AM has already passed and the day is unclear, Nudgilo asks which day. The saved reminder includes the full announcement and the separate checklist items.

- Android schedules a device alarm using Alarms & reminders permission. The alarm uses the device’s alarm volume and a text-to-speech voice. Without exact-alarm access, the system may deliver a later notification instead.
- On iOS 26.1 and later, allow AlarmKit access for a scheduled spoken alarm. Older iOS versions or declined AlarmKit access use a local notification with a short spoken sound when available. That notification follows the phone’s sound and Focus settings.
- The phone prepares the alarm when you save it. Once armed, playback does not need a backend connection. Manual reminders can be saved without an OpenAI key. The API also offers AI-generated MP3s.

Use HTTPS and per-user credentials for a released app.

Run `npm test` from this directory to exercise SQLite, scheduling, and the HTTP API with mocked AI responses.
# Clock-and-clue-backend
# Nudgilo-backend
# Nudgilo-backend
