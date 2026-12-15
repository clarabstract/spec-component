<!-- format: https://github.com/clarabstract/spec-component/blob/v0.3/references/script.md -->
# export-day-plan

Prints one room's bookings for a day.

## Usage

Run it from anywhere:

    export-day-plan <room> [--format <name>]

## Arguments and options

| Name | Required | Default | Meaning | Serves |
| --- | --- | --- | --- | --- |
| `<room>` | yes | None | The room's code, such as `2.14` | @spec(room-booking:requirements.view.day-plan) |
| `--format <name>` | no | `text` | `text\|json`: how `stdout` is written | @spec(room-booking:requirements.view.day-plan) |

## Environment

A variable set to nothing counts as not set.

| Variable | Required | Meaning | Serves |
| --- | --- | --- | --- |
| `BOOKING_TOKEN` | yes | The caller's credential | @spec(partly: "room-booking:requirements.access.two-roles") |

## Reads

- `contracts.room-booking-service.schema.Query.bookings`: the
  bookings of `<room>`, for today.
  @spec(room-booking:requirements.view.day-plan)

## Writes

- `stdout`: one line per booking, its start, end and status.
  @spec(room-booking:requirements.view.day-plan)
- `nothing else`: no file and no change to a booking.
  @spec(room-booking:requirements.view.day-plan)

## Exit codes

| Code | Meaning | Serves |
| --- | --- | --- |
| `0` | The bookings were printed, or there are none | @spec(room-booking:requirements.view.day-plan) |
| `2` | The arguments are wrong, or `BOOKING_TOKEN` is not set | @spec(room-booking:requirements.view.day-plan) |
