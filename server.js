import http from "node:http";
import { readFile, writeFile, chmod, mkdir } from "node:fs/promises";
import { randomBytes, scryptSync, timingSafeEqual } from "node:crypto";
import { extname, join, normalize } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL(".", import.meta.url));
const PORT = Number(process.env.PORT || 8787);
let oddsKey = process.env.ODDS_API_KEY || "";
let adminSalt = "";
let adminHash = "";
const DATA_DIR = process.env.EDGEFINDER_DATA_DIR || ROOT;
const SECRET_FILE = join(DATA_DIR, ".edgefinder-secrets.json");
const ACCESS_PASSWORD = process.env.EDGEFINDER_ACCESS_PASSWORD || "";
const ODDS_BASE = "https://api.the-odds-api.com/v4";
const KALSHI_BASE = "https://external-api-read.kalshi.com/trade-api/v2";
const cache = new Map();

async function loadSecrets() {
  await mkdir(DATA_DIR, { recursive: true });
  try {
    const saved = JSON.parse(await readFile(SECRET_FILE, "utf8"));
    if (!oddsKey && typeof saved.oddsKey === "string") oddsKey = saved.oddsKey;
    adminSalt = saved.adminSalt || "";
    adminHash = saved.adminHash || "";
  } catch (err) { if (err.code !== "ENOENT") console.error("Could not read local secrets file:", err.message); }
}
function passwordMatches(password) {
  if (!adminSalt || !adminHash) return false;
  const candidate = scryptSync(password, Buffer.from(adminSalt, "hex"), 64);
  const expected = Buffer.from(adminHash, "hex");
  return candidate.length === expected.length && timingSafeEqual(candidate, expected);
}
async function saveSecrets() {
  const payload = JSON.stringify({ oddsKey, adminSalt, adminHash }, null, 2) + "\n";
  await writeFile(SECRET_FILE, payload, { mode: 0o600 });
  try { await chmod(SECRET_FILE, 0o600); } catch {}
}

function cached(key, ttlMs, loader) {
  const hit = cache.get(key);
  if (hit && Date.now() - hit.time < ttlMs) return Promise.resolve(hit.value);
  return loader().then(value => { cache.set(key, { time: Date.now(), value }); return value; });
}
function json(res, status, body, headers={}) {
  res.writeHead(status, {"content-type":"application/json; charset=utf-8", "cache-control":"no-store", ...headers});
  res.end(JSON.stringify(body));
}
async function fetchJson(url, headers={}) {
  const r = await fetch(url, {headers, signal: AbortSignal.timeout(18000)});
  const text = await r.text();
  let data; try { data = JSON.parse(text); } catch { data = {message:text}; }
  if (!r.ok) {
    const err = new Error(data.message || data.error || `Upstream HTTP ${r.status}`);
    err.status = r.status; throw err;
  }
  return {data, headers:r.headers};
}
const sportsWords = /\b(nfl|nba|wnba|nhl|mlb|ncaa|college football|college basketball|soccer|premier league|champions league|ufc|mma|tennis|golf|football|basketball|hockey|baseball|match|game|points|touchdown|spread|moneyline)\b/i;

function isAuthorized(req) {
  // Cloud deployments must set EDGEFINDER_ACCESS_PASSWORD. Local development
  // can run without it; Render deployments are protected when configured.
  if (!ACCESS_PASSWORD) return process.env.NODE_ENV !== "production";
  const header = req.headers.authorization || "";
  if (!header.startsWith("Basic ")) return false;
  let decoded;
  try { decoded = Buffer.from(header.slice(6), "base64").toString("utf8"); } catch { return false; }
  const separator = decoded.indexOf(":");
  if (separator < 0) return false;
  const supplied = Buffer.from(decoded.slice(separator + 1));
  const expected = Buffer.from(ACCESS_PASSWORD);
  return supplied.length === expected.length && timingSafeEqual(supplied, expected);
}

async function routeApi(url, req, res) {
  if (url.pathname === "/api/health") {
    return json(res, 200, {ok:true, oddsKeyConfigured:Boolean(oddsKey), adminPasswordConfigured:Boolean(adminHash), refreshSeconds:30});
  }
  if (url.pathname === "/api/settings/credentials" && req.method === "POST") {
    let body = "";
    for await (const chunk of req) { body += chunk; if (body.length > 12000) return json(res, 413, {error:"Request too large"}); }
    let input; try { input = JSON.parse(body || "{}"); } catch { return json(res, 400, {error:"Invalid JSON"}); }
    const key = String(input.oddsKey || "").trim();
    const password = String(input.adminPassword || "");
    if (!/^[-A-Za-z0-9_]{20,200}$/.test(key)) return json(res, 400, {error:"Enter a valid Odds API key."});
    if (password.length < 12 || password.length > 200) return json(res, 400, {error:"Create an admin password at least 12 characters long."});
    if (adminHash && !passwordMatches(password)) return json(res, 403, {error:"Admin password is incorrect."});
    if (!adminHash) {
      adminSalt = randomBytes(16).toString("hex");
      adminHash = scryptSync(password, Buffer.from(adminSalt, "hex"), 64).toString("hex");
    }
    oddsKey = key;
    cache.clear();
    await saveSecrets();
    return json(res, 200, {ok:true, message:"Odds API key saved securely on this server. The key is never sent back to the browser."});
  }
  if (url.pathname === "/api/settings/credentials" && req.method !== "POST") return json(res, 405, {error:"Method not allowed"}, {allow:"POST"});
  if (url.pathname === "/api/sports") {
    if (!oddsKey) return json(res, 424, {error:"Missing ODDS_API_KEY. Add it to .env and restart the server."});
    const result = await cached("sports", 6*60*60*1000, async () =>
      (await fetchJson(`${ODDS_BASE}/sports`, {"x-api-key":oddsKey})).data);
    return json(res, 200, {sports:result});
  }
  if (url.pathname === "/api/odds") {
    if (!oddsKey) return json(res, 424, {error:"Missing ODDS_API_KEY. Add it to .env and restart the server."});
    const sport = url.searchParams.get("sport") || "upcoming";
    if (!/^[a-z0-9_]+$/.test(sport)) return json(res, 400, {error:"Invalid sport key"});
    const key = `odds:${sport}`;
    const result = await cached(key, 25000, async () => {
      const apiUrl = new URL(`${ODDS_BASE}/sports/${sport}/odds`);
      apiUrl.searchParams.set("regions","us");
      apiUrl.searchParams.set("markets","h2h,spreads,totals");
      apiUrl.searchParams.set("oddsFormat","decimal");
      const upstream = await fetchJson(apiUrl, {"x-api-key":oddsKey});
      return {events:upstream.data, quota:{
        remaining:upstream.headers.get("x-requests-remaining"),
        used:upstream.headers.get("x-requests-used"),
        last:upstream.headers.get("x-requests-last")
      }};
    });
    return json(res, 200, result);
  }
  if (url.pathname === "/api/props") {
    if (!oddsKey) return json(res, 424, {error:"Missing ODDS_API_KEY. Add it to .env and restart the server."});
    const sport = url.searchParams.get("sport") || "";
    const eventId = url.searchParams.get("eventId") || "";
    const markets = url.searchParams.get("markets") || "";
    const allowed = new Set(["player_points","player_rebounds","player_assists","player_threes","player_pass_yds","player_pass_tds","player_rush_yds","player_receptions","player_reception_yds","player_shots_on_goal"]);
    const requested = markets.split(",").filter(Boolean);
    if (!/^[a-z0-9_]+$/.test(sport) || !/^[a-zA-Z0-9_-]+$/.test(eventId) || !requested.length || requested.some(m=>!allowed.has(m)))
      return json(res,400,{error:"Invalid sport, eventId, or unsupported props market."});
    const cacheKey=`props:${sport}:${eventId}:${requested.join(",")}`;
    const result=await cached(cacheKey,20000,async()=>{
      const apiUrl=new URL(`${ODDS_BASE}/sports/${sport}/events/${eventId}/odds`);
      apiUrl.searchParams.set("regions","us");
      apiUrl.searchParams.set("markets",requested.join(","));
      apiUrl.searchParams.set("oddsFormat","decimal");
      const upstream=await fetchJson(apiUrl,{"x-api-key":oddsKey});
      return {event:upstream.data,quota:{
        remaining:upstream.headers.get("x-requests-remaining"),
        used:upstream.headers.get("x-requests-used"),
        last:upstream.headers.get("x-requests-last")
      }};
    });
    return json(res,200,result);
  }
  if (url.pathname === "/api/kalshi/sports") {
    const limit = Math.min(1000,Math.max(1,Number(url.searchParams.get("limit")||1000)));
    const result = await cached(`kalshi:sports:${limit}`,15000,async()=>{
      const apiUrl=new URL(`${KALSHI_BASE}/markets`);
      apiUrl.searchParams.set("status","open");
      apiUrl.searchParams.set("limit",String(limit));
      const upstream=await fetchJson(apiUrl);
      const all=upstream.data.markets||[];
      const markets=all.filter(m=>sportsWords.test(`${m.title||""} ${m.subtitle||""} ${m.event_ticker||""} ${m.ticker||""}`));
      return {markets, scanned:all.length, cursor:upstream.data.cursor||null};
    });
    return json(res,200,result);
  }
  return json(res,404,{error:"API route not found"});
}

const mime = {".html":"text/html; charset=utf-8",".css":"text/css; charset=utf-8",".js":"text/javascript; charset=utf-8",".json":"application/json; charset=utf-8",".svg":"image/svg+xml"};
const server=http.createServer(async(req,res)=>{
  try{
    const url=new URL(req.url,"http://localhost");
    if (!isAuthorized(req)) {
      res.writeHead(401, {"www-authenticate": 'Basic realm="EdgeFinder Private Dashboard", charset="UTF-8"', "cache-control":"no-store", "content-type":"text/plain; charset=utf-8"});
      return res.end("EdgeFinder is private. Sign in with your dashboard password.");
    }
    if(url.pathname.startsWith("/api/")) return await routeApi(url,req,res);
    const requested=url.pathname==="/"?"index.html":decodeURIComponent(url.pathname.slice(1));
    const safe=normalize(requested).replace(/^(\.\.(\/|\\|$))+/, "");
    const file=join(ROOT,"public",safe);
    const body=await readFile(file);
    res.writeHead(200,{"content-type":mime[extname(file)]||"application/octet-stream"});
    res.end(body);
  }catch(err){
    if(err.code==="ENOENT") return json(res,404,{error:"Not found"});
    json(res,err.status||500,{error:err.message||"Server error"});
  }
});
loadSecrets().then(()=>server.listen(PORT,()=>console.log(`EdgeFinder running at http://localhost:${PORT}`)));
