# Architecture

```text
Hermes Desktop SDK
        │
   src/bridge.js          source ownership, listeners, metadata, freshness leases
        │
   src/runtime.js         immutable normalized agents, identities, relationships
        │
   src/app.js             selection, themes, roster, inspector, clean display
        │
   src/world.js           canvas lifecycle, capacity, movement, hit testing
        │
   src/art/               original procedural scenery and characters
```

The scene renderer can run without Hermes. The host adapter is injected rather
than imported into the state engine. New host integrations can map their own
observations into the same runtime without changing the realms.

## What is observed

The active route's open socket and public activity events feed the runtime.
On Desktop, `gatewayProfile` identifies the socket's profile. A focused tile
can belong to a different profile, and a focused draft has no runtime ID.
Explicit source/profile/session-tagged foreign events can establish a passive
45-second observation lease. A lease means **observed event stream**, not verified
socket health. Leases apply to the source/profile stream, not per-agent heartbeats.

Unknown events, replayed frames and housekeeping cannot create agents or renew
those leases. Disconnect and route changes invalidate supported work claims.
A replay gap marks the affected session unverified until fresh evidence arrives.
A tool failure raises a reminder while later tools can continue the turn.
Waiting and error reminders persist until dismissed locally. Dismissal cannot
approve a request or change execution.

The adapter requests profile names on the already-active route. Selecting a
live agent with a durable session ID enables route discovery for that connection.
Navigation requires one matching Desktop profile and connection ID. Several
Desktop profiles may share the same backend profile alias.

The public event stream does not guarantee push coverage of every modern approval
or clarification prompt. Pixel Worlds is not the authoritative approval inbox;
use the session's native controls. Native shortcuts navigate to Hermes capability,
connection and scheduler views rather than recreating their permission model.

## State and privacy

Each agent has source/profile/session-qualified identity, stable appearance slot,
optional real parent relationship, status, activity category and timestamps.
Snapshots are immutable. Private message bodies, reasoning text, tool arguments
and tool results are not retained by the runtime. It retains event categories and
metadata needed to describe activity, not a transcript. The roster is in memory;
visual preferences use plugin-scoped storage.

The plugin makes no telemetry uploads. Rendering a local scene does not send
content to an image service. The standalone browser preview uses only fixtures.

### Roster lifetime

Both views share one roster for the lifetime of the plugin registration.
Completed and unverified sessions keep their slots, names, relationships and
reminders. A 45-second lease expiry changes the evidence for a source and
leaves its roster searchable. Paging and filtering only change the view.

Memory therefore grows with distinct agents, owners and observed session IDs.
There is no fixed roster limit. The runtime shares immutable rows across
updates, keeps one sequence cursor per tracked stream, and replaces profile
labels when it refreshes a source. The default history holds 120 events and
the tool replay cache holds up to 4,096 identifiers. Unloading the plugin
clears both rosters, including the ship's references, and releases runtime
metadata and replay caches. A new registration starts with an empty roster.

## Renderer constraints

The renderer accepts `update({theme,agents,selectedId,reducedMotion,paused})`,
`resize(width,height,dpr)`, `setVisible(bool)` and `destroy()`. It exposes metrics
and DPR-correct hit regions. Selection callbacks receive an agent ID.

Office/café and imported-v1 art capacity is twelve; the UI owns paging and
exposes off-stage counts. The built-in TNG ship instead uses one shared local
`createShip` presentation store: eleven bridge stations, eight Engineering
stations (19 total). Bridge allocation fills command/helm, tactical, then three
aft computer stations before companion chairs and side-bay overflow. The chief engineer's office artwork remains dormant in
source: no allocation, navigation, transfers, idle visits or tea action reach it.
Saved office preferences fall back to Bridge. Full rosters—not filtered or
paged slices—feed that store. Other-room, transit and off-stage counts are
distinct; surplus crew remains in the accessible selector/roster.

`src/ship-layout.js` owns authored station exit paths and doorway geometry.
Travel is serialized per live/demo population, reserves the destination, and
uses release/walk/open/cross/close/transit/arrive/reseat phases. Helm seats have
separate standing anchors and bounded, nonwalking chair releases; departures
and reversed arrivals clear furniture and occupied stations. Interrupted idle
visits retrace reached waypoints only. Reduced motion settles local
travel without animation. Quiet disables automatic idle visits; active,
unverified and attention-bearing crew are never recruited for them. Manual
placement changes scenery only, never task routing or runtime telemetry.

Shared clocks track each renderer's participation: inactive consumers cannot
reset an active view, and the last paused/hidden/destroyed view releases its
clock without catch-up on resume. Older RAF timestamps cannot rewind time.

The two routes share location and selection while mounted under the same plugin
registration. Shared selection is authoritative, including explicit `null`
deselection; a route must not restore its stale local selection. Scene controls
use the same compact native buttons and neutral host palette across worlds;
Trek styling belongs inside the scene, not in a separate oversized control panel.
Room, night lighting and scene energy persist as cosmetic
preferences; rosters, movement and effects do not persist.
Imported-v1 TNG files remain static twelve-anchor scenes; they do not gain
executable multi-room behavior or change their schema.

Changing themes changes art, not state. Static scenery is cached. Animation is
capped at 30fps, and hidden or paused scenes stop scheduling animation frames.
The canvas follows the scene's pixel grid rather than smoothing individual sprites.
