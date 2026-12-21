# Room heating (blueprint)

One automation per room, built from the blueprint
[`room_heating.yaml`](../../config/blueprints/automation/sem/room_heating.yaml).
Instances: [`heating_rooms.yaml`](../../config/automations/heating_rooms.yaml).
Live for all six TRV rooms since 2026-12-18; the old snapshot/restore
window automation (`heating.yaml`) is removed.

## Design

- **Stateless.** Every trigger recomputes the target from the current
  inputs. Nothing is stored or restored, so a restart, a missed event or a
  manual change can never leave a stale value behind.
- **Priority:** window open (hvac `off`) > first matching rule > base
  temperature.
- **Rules** (input `rules`, ordered list): each rule has optional `when`
  (all entities `on`/`active`), optional `unless` (no entity `on`/`active`)
  and a `schedule` of `"HH:MM": temperature`. The latest entry at or
  before now applies; before the first entry of the day, the last entry
  carries over from the previous evening.
- **Triggers:** every schedule point of every rule (template trigger on the
  minute), state changes of `watched_entities`, window open (after 30 s),
  window closed, HA start, daily re-apply at 00:01, and "all TRVs of the
  area reachable again".
- **TRVs** are resolved from the area registry (`climate.*` in the area).
- **Manual changes at the TRV** last until the next trigger.
- `mode: restart`. Each TRV is set on its own with `continue_on_error`.
  Writes are skipped when the TRV already has the target mode/setpoint.

### Failure handling

| Situation | Behaviour |
| --- | --- |
| TRV `unavailable`/`unknown` | skipped; re-run once all TRVs of the area are back |
| Window sensor `unavailable` | counts as closed — heat rather than leave the room cold |
| `when` entity unavailable (e.g. workday sensor) | rule does not match, next rule applies |
| Target outside TRV range | clamped to `min_temp`/`max_temp` (tado X: 5–30 °C) |

## Rooms

Source: `raumtemperatur.xlsx` (2026-12-18). "Weekend" means the workday
sensor (`binary_sensor.workday_sensor_de_he`) is off, i.e. also public
holidays in Hesse. The vacation switch `input_boolean.heating_vacation`
turns workdays into weekend days.

| Room (xlsx) | Area | Rules |
| --- | --- | --- |
| Bad EG | `toilet` | always 19 °C |
| Bad OG | `bathroom` | workday 07:00–10:30 24 °C; weekend 09:00–12:00 24 °C; otherwise 19 °C |
| Schlafzimmer (office) | `bedroom` | workday 08:00–17:00 24 °C; otherwise 19 °C |
| Wohnzimmer | `living_room` | boost timer active → 24 °C; workday 05:30–22:00 24 °C; weekend 09:00–24:00 24 °C; otherwise 19 °C |
| Anna | `anna_room` | `input_boolean.anna_present` on → 24 °C, otherwise 20 °C |
| Lea | `lea_room` | `input_boolean.lea_present` on → 09:00–20:00 23 °C, otherwise 20 °C; away → 19 °C |

Controls on the "Sven" dashboard (card "Heizung"): "Anna ist da",
"Lea ist da", a button that starts `timer.living_room_boost` (1 h at
24 °C), and the timer row with the remaining time (tap cancels the boost).

Adding a room or scenario: copy a block in `heating_rooms.yaml`, write the
rules, and list every `when`/`unless` entity in `watched_entities`.

## Findings on the tado X TRVs (Matter)

- `hvac_modes: [off, heat]`, `min_temp` 5, `max_temp` 30 on all eight TRVs.
  The setpoint survives an `off`/`heat` cycle.
- **The tado app schedule cannot be switched off** (the last block of a
  day cannot be deleted), and a setpoint written via Matter only holds
  until the next tado block. Therefore every room's tado schedule is
  flattened to one block per day at 19 °C; the blueprint re-applies its
  target at 00:00 schedule points and at 00:01 every day. The TRV clock
  runs ~30 s ahead of HA.
- **The TRVs run their own open-window detection** (temperature drop): they
  report `off` for exactly 15 min and then return to `heat`, also in the
  living room, which has no contact sensor. The blueprint does not react to
  this.
- **Template pitfall** (found during deployment): HA turns a rendered
  variable into a native type with `literal_eval`, so only `True`/`False`
  become booleans. A literal `false` in a template stays the string
  `"false"` — which is truthy. Use `{{ false }}`.
- Frost protection while `off`: **not verified yet** — check the valve
  behaviour on a cold night.

## Deploying a change

`config/` in this repository is a working copy; the live files are on the
Samba share `//homeassistant/config`. Copy changed files there, then:

1. Check configuration (Developer Tools → YAML → Check configuration).
2. Reload what changed: Automations (blueprint and instances), Input
   booleans, Timers. The dashboard reloads in the browser.
3. Run the affected automations once (Settings → Automations → Run), so
   they apply the current target without waiting for a trigger.
