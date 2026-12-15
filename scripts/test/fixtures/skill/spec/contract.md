<!-- format: https://github.com/clarabstract/spec-component/blob/v0.3/references/skill.md -->
# book-a-room

## Arguments

| Name | Required | Meaning | Serves |
| --- | --- | --- | --- |
| `slot` | no | When the room is needed | @spec(room-booking:requirements.view.free-rooms) |

## Outputs

- `held-rooms`: the rooms held, in the
  [held-rooms format](https://github.com/example/book-a-room/blob/v1.0/references/held-rooms.md)
  @spec(room-booking:requirements.view.free-rooms)

## Calls

- `contracts.room-booking-service.schema.Mutation.confirmBooking`:
  confirms the hold @spec(room-booking:requirements.book.confirm)

## Promises

- `asks-first`: never confirms a room the person hasn't agreed to
  @spec(room-booking:requirements.book.confirm)
