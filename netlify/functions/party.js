import { getStore } from "@netlify/blobs";

const STORE_NAME = "skuik-party";
const MAX_MEMBERS = 10;
const MAX_MARKERS = 50;
const WATCH_TIMEOUT_MS = 15000;
const WATCH_POLL_MS = 500;

let store;

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "Content-Type, X-Exclusive-User, X-Admin-Key",
  "Access-Control-Allow-Methods": "POST, OPTIONS"
};

const json = (data, status = 200) => new Response(JSON.stringify(data), {
  status,
  headers: {
    "Content-Type": "application/json; charset=utf-8",
    ...corsHeaders
  }
});

const getStoreInstance = () => {
  if (!store) {
    store = getStore({ name: STORE_NAME, consistency: "strong" });
  }
  return store;
};

const partyKey = code => `party:${code}`;
const markersKey = code => `markers:${code}`;

const markerReadOptions = { type: "json", consistency: "strong" };
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));

const numberOrZero = value => {
  const number = Number(value);
  return Number.isFinite(number) ? number : 0;
};

const sameName = (first, second) =>
  typeof first === "string" &&
  typeof second === "string" &&
  first.toLowerCase() === second.toLowerCase();

const normalizeParty = party => ({
  code: String(party.code),
  leader: party.leader || null,
  members: Array.isArray(party.members) ? party.members : [],
  markers: Array.isArray(party.markers) ? party.markers : []
});

const mergeMarkers = (...groups) => {
  const markers = new Map();
  for (const group of groups) {
    if (!Array.isArray(group)) continue;
    for (const marker of group) {
      if (!marker || typeof marker !== "object") continue;
      markers.set(String(marker.id || JSON.stringify(marker)), marker);
    }
  }
  return [...markers.values()];
};

const getParty = async code => {
  if (!code) return null;
  const store = getStoreInstance();
  const [party, markerState] = await Promise.all([
    store.get(partyKey(code), markerReadOptions),
    store.get(markersKey(code), markerReadOptions)
  ]);
  if (!party) return null;
  const storedMarkers = Array.isArray(markerState) ? markerState : markerState?.markers;
  return normalizeParty({
    ...party,
    markers: mergeMarkers(party.markers, storedMarkers)
  });
};

const getPartyWatchState = async code => {
  if (!code) return null;
  const store = getStoreInstance();
  const [party, markerState] = await Promise.all([
    store.get(partyKey(code), markerReadOptions),
    store.getWithMetadata(markersKey(code), markerReadOptions)
  ]);
  if (!party) return null;
  const storedMarkers = Array.isArray(markerState?.data) ? markerState.data : markerState?.data?.markers;
  return {
    party: normalizeParty({
      ...party,
      markers: mergeMarkers(party.markers, storedMarkers)
    }),
    markerETag: markerState?.etag || ""
  };
};

const saveParty = async party => {
  await getStoreInstance().setJSON(partyKey(party.code), party);
};

const updateParty = async (code, updater) => {
  const store = getStoreInstance();
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const state = await store.getWithMetadata(partyKey(code), markerReadOptions);
    if (!state) return { notFound: true };
    const party = normalizeParty(state.data);
    const accepted = await updater(party);
    if (accepted === false) return { rejected: true, party };
    const options = state.etag ? { onlyIfMatch: state.etag } : { onlyIfNew: true };
    const result = await store.setJSON(partyKey(code), party, options);
    if (result?.modified !== false) return { party };
  }
  throw new Error("Could not update party");
};

const addMarker = async (code, party, marker) => {
  const store = getStoreInstance();
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const state = await store.getWithMetadata(markersKey(code), markerReadOptions);
    const stateMarkers = state
      ? (Array.isArray(state.data) ? state.data : state.data?.markers)
      : null;
    const current = state ? mergeMarkers(party.markers, stateMarkers) : party.markers;
    const next = activeMarkers({ markers: current }).concat(marker).slice(-MAX_MARKERS);
    const options = state?.etag ? { onlyIfMatch: state.etag } : { onlyIfNew: true };
    const result = await store.setJSON(markersKey(code), { code, markers: next }, options);
    if (result?.modified !== false) return;
  }
  throw new Error("Could not save marker");
};

const deleteMarkers = async code => {
  await getStoreInstance().delete(markersKey(code));
};

const deleteParty = async code => {
  const store = getStoreInstance();
  await Promise.all([store.delete(partyKey(code)), store.delete(markersKey(code))]);
};

const activeMarkers = party => {
  const now = Date.now();
  party.markers = party.markers.filter(marker =>
    Number.isFinite(marker.createdAt) &&
    Number.isFinite(marker.durationMs) &&
    now - marker.createdAt < marker.durationMs
  );
  return party.markers;
};

const normalizeMember = (body, isLeader = false) => ({
  username: String(body.username || "User"),
  uid: String(body.uid || "#1"),
  hwid: String(body.hwid || ""),
  x: numberOrZero(body.x),
  y: numberOrZero(body.y),
  z: numberOrZero(body.z),
  dimension: String(body.dimension || "overworld"),
  lastSeen: Date.now(),
  isLeader
});

const findMemberIndex = (party, body) => party.members.findIndex(member =>
  sameName(member.username, body.username) ||
  (body.uid && body.uid !== "#1" && member.uid === body.uid)
);

const updatePartyMember = (party, body) => {
  const index = findMemberIndex(party, body);

  if (index >= 0) {
    party.members[index] = {
      ...party.members[index],
      x: numberOrZero(body.x),
      y: numberOrZero(body.y),
      z: numberOrZero(body.z),
      dimension: String(body.dimension || party.members[index].dimension || "overworld"),
      lastSeen: Date.now()
    };
  } else {
    if (party.members.length >= MAX_MEMBERS) return false;
    party.members.push(normalizeMember(body));
  }

  if (!party.leader && party.members.length > 0) {
    party.leader = {
      username: party.members[0].username,
      uid: party.members[0].uid
    };
  }

  party.members.forEach(member => {
    member.isLeader = Boolean(party.leader && sameName(member.username, party.leader.username));
  });

  return true;
};

const randomCode = () => String(Math.floor(100000 + Math.random() * 900000));

const createParty = async body => {
  let code;
  let attempts = 0;

  do {
    code = randomCode();
    attempts += 1;
    if (await getParty(code)) code = null;
  } while (!code && attempts < 20);

  if (!code) return json({ success: false, error: "Could not create party" }, 500);

  const member = normalizeMember(body, true);
  const party = {
    code,
    leader: { username: member.username, uid: member.uid },
    members: [member],
    markers: []
  };

  await deleteMarkers(code);
  await saveParty(party);
  return json({ success: true, code, party });
};

const joinParty = async (code, body) => {
  const updated = await updateParty(code, party => {
    if (findMemberIndex(party, body) < 0 && party.members.length >= MAX_MEMBERS) return false;
    return updatePartyMember(party, body);
  });
  if (updated.notFound) return json({ success: false, error: "Party not found" }, 404);
  if (updated.rejected) return json({ success: false, error: "Party is full" }, 409);

  const party = await getParty(code);
  if (!party) return json({ success: false, error: "Party not found" }, 404);
  return json({
    success: true,
    leader: party.leader,
    members: party.members,
    markers: activeMarkers(party)
  });
};

const syncParty = async (code, body) => {
  const updated = await updateParty(code, party => updatePartyMember(party, body));
  if (updated.notFound) return json({ success: false, disbanded: true }, 404);
  if (updated.rejected) return json({ success: false, error: "Party is full" }, 409);

  const party = await getParty(code);
  if (!party) return json({ success: false, disbanded: true }, 404);
  activeMarkers(party);

  return json({
    success: true,
    leader: party.leader,
    members: party.members,
    markers: party.markers
  });
};

const placeMarker = async (code, body) => {
  const party = await getParty(code);
  if (!party) return json({ success: false, error: "Party not found" }, 404);

  const memberIndex = findMemberIndex(party, body);
  if (memberIndex < 0) return json({ success: false, error: "Not a party member" }, 403);

  const member = party.members[memberIndex];
  const durationSeconds = Math.min(300, Math.max(1, Number(body.duration) || 15));
  const marker = {
    id: `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`,
    creatorUsername: member.username,
    creatorUid: member.uid,
    x: numberOrZero(body.x),
    y: numberOrZero(body.y),
    z: numberOrZero(body.z),
    dimension: String(body.dimension || member.dimension || "overworld"),
    createdAt: Date.now(),
    durationMs: durationSeconds * 1000
  };

  await addMarker(code, party, marker);
  return json({ success: true, marker });
};

const watchParty = async (code, body) => {
  let state = await getPartyWatchState(code);
  if (!state) return json({ success: false, disbanded: true }, 404);
  if (findMemberIndex(state.party, body) < 0) {
    return json({ success: false, error: "Not a party member" }, 403);
  }

  const hasCursor = typeof body.lastMarkerETag === "string";
  if (!hasCursor || body.lastMarkerETag !== state.markerETag) {
    return json({ success: true, changed: true, markerETag: state.markerETag });
  }

  const started = Date.now();
  let lastEtag = state.markerETag;
  while (Date.now() - started < WATCH_TIMEOUT_MS) {
    await wait(WATCH_POLL_MS);
    state = await getPartyWatchState(code);
    if (!state) return json({ success: false, disbanded: true }, 404);
    if (state.markerETag !== lastEtag) {
      return json({ success: true, changed: true, markerETag: state.markerETag });
    }
    lastEtag = state.markerETag;
  }

  return json({ success: true, timeout: true, markerETag: state.markerETag });
};

const leaveParty = async (code, body) => {
  const party = await getParty(code);
  if (!party) return json({ success: true, disbanded: true });

  const index = findMemberIndex(party, body);
  if (index >= 0) party.members.splice(index, 1);

  if (party.members.length === 0) {
    await deleteParty(code);
    return json({ success: true, disbanded: true });
  }

  if (party.leader && sameName(party.leader.username, body.username)) {
    party.leader = {
      username: party.members[0].username,
      uid: party.members[0].uid
    };
  }

  party.members.forEach(member => {
    member.isLeader = Boolean(party.leader && sameName(member.username, party.leader.username));
  });

  await saveParty(party);
  return json({
    success: true,
    leader: party.leader,
    members: party.members,
    markers: activeMarkers(party)
  });
};

const clearParty = async (code, body) => {
  const party = await getParty(code);
  if (!party) return json({ success: true, disbanded: true });

  const isLeader = party.leader && (
    sameName(party.leader.username, body.username) ||
    (body.uid && party.leader.uid === body.uid)
  );

  if (!isLeader) return json({ success: false, error: "Only leader can clear party" }, 403);

  await deleteParty(code);
  return json({ success: true, disbanded: true });
};

export default async function handler(req, context) {
  if (req.method === "OPTIONS") {
    return new Response(null, { status: 204, headers: corsHeaders });
  }

  const requiredKey = process.env.PARTY_ADMIN_KEY;
  if (requiredKey && req.headers.get("x-admin-key") !== requiredKey) {
    return json({ success: false, error: "Unauthorized" }, 401);
  }

  if (req.method !== "POST") {
    return json({ success: false, error: "Method not allowed" }, 405);
  }

  let body;
  try {
    body = await req.json();
  } catch {
    return json({ success: false, error: "Invalid JSON" }, 400);
  }

  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return json({ success: false, error: "Invalid body" }, 400);
  }

  const url = new URL(req.url);
  const endpoint = context?.params?.endpoint ||
    url.searchParams.get("endpoint") ||
    url.pathname.split("/").filter(Boolean).pop();

  try {
    switch (endpoint) {
      case "create":
        return await createParty(body);
      case "join":
        return await joinParty(body.code, body);
      case "sync":
        return await syncParty(body.code, body);
      case "watch":
        return await watchParty(body.code, body);
      case "marker":
        return await placeMarker(body.code, body);
      case "leave":
        return await leaveParty(body.code, body);
      case "clear":
        return await clearParty(body.code, body);
      default:
        return json({ success: false, error: "Unknown endpoint" }, 404);
    }
  } catch (error) {
    console.error("Party function error:", error instanceof Error ? error.message : String(error));
    if (error instanceof Error && error.stack) console.error(error.stack);
    return json({ success: false, error: "Internal server error" }, 500);
  }
}
