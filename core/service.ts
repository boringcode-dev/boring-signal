// Port of internal/service/service.go. No in-process scheduler here —
// Cloudflare Cron Triggers (and, in a later Deno adapter, Deno.cron) own
// scheduling entirely; see platforms/cloudflare/src/index.ts.

import type {
  CardView,
  ErrorView,
  FeedItem,
  FeedSort,
  RefreshOutcome,
  SourceSnapshot,
} from "./domain.ts";
import { classifySourceError } from "./health.ts";
import {
  applyMomentumDeltas,
  cardMomentum,
  MOMENTUM_HISTORY_WINDOW_MS,
  momentumValue,
} from "./momentum.ts";
import type { Embedder, FeedRepository } from "./ports.ts";
import {
  assignClusters,
  collapseClusterItems,
  DEFAULT_CLUSTER_POOL_SIZE,
  shortlistClusterPool,
  type ClusterCandidate,
  type ClusterOptions,
} from "./personalize/cluster.ts";
import { itemKey } from "./personalize/rank.ts";
import { rankBySimilarity } from "./personalize/similarity.ts";
import {
  fuseSearchResults,
  type SearchMode,
  type SearchRanking,
} from "./search.ts";
import type { Source } from "./sources/index.ts";
import { paginate } from "./sources/listInMemory.ts";

const MAX_EMBEDDING_TEXT_LENGTH = 1000;

export interface RefreshClusterConfig {
  /** Recent items compared against, newest `last_seen_at` first. */
  poolSize?: number;
  options?: ClusterOptions;
}

interface PendingClusterUpdate {
  source: string;
  externalId: string;
  clusterId: string;
}

export async function refreshAll(
  sources: Source[],
  repo: FeedRepository,
  embedder: Embedder,
  clusterConfig: RefreshClusterConfig = {},
): Promise<RefreshOutcome[]> {
  return Promise.all(
    sources.map((source) => refreshOne(source, repo, embedder, clusterConfig)),
  );
}

export async function refreshOne(
  source: Source,
  repo: FeedRepository,
  embedder: Embedder,
  clusterConfig: RefreshClusterConfig = {},
): Promise<RefreshOutcome> {
  const attemptedAtIso = new Date().toISOString();
  let items: FeedItem[];
  let notModified = false;
  let empty = false;
  try {
    if (source.fetchResult) {
      const result = await source.fetchResult();
      items = result.items;
      notModified = result.notModified === true;
      empty = result.empty === true;
    } else {
      items = await source.fetch();
    }
  } catch (error) {
    const message = errorMessage(error);
    // Classify the raw message here: recordFailure caps it at 500 characters,
    // and /status must keep the failure category (issue #55).
    await repo.recordFailure(
      source.key(),
      attemptedAtIso,
      message,
      classifySourceError(message),
    );
    return { source: source.key(), ok: false, itemCount: 0, error: message };
  }
  if (notModified || empty) {
    // Nothing to write: a conditional-GET hit (stored snapshot is current)
    // or a valid feed document with zero entries (a brand-new feed is not a
    // failure). Only the success stamp moves; stored items stay intact.
    await repo.recordUnchangedSnapshot(source.key(), attemptedAtIso);
    return {
      source: source.key(),
      ok: true,
      itemCount: 0,
      ...(notModified ? { notModified: true } : {}),
      ...(empty ? { empty: true } : {}),
    };
  }
  if (items.length === 0) {
    const message = "source returned zero items";
    await repo.recordFailure(
      source.key(),
      attemptedAtIso,
      message,
      classifySourceError(message),
    );
    return { source: source.key(), ok: false, itemCount: 0, error: message };
  }
  await applySnapshotMomentum(source.key(), items, repo, attemptedAtIso);
  const embeddings = await embedNewItems(source.key(), items, repo, embedder);
  const pendingClusterUpdates = await assignSnapshotClusters(
    items,
    embeddings,
    repo,
    clusterConfig,
  );
  try {
    await repo.saveSnapshot(source.key(), attemptedAtIso, items, embeddings);
  } catch (error) {
    const message = errorMessage(error);
    await repo.recordFailure(
      source.key(),
      attemptedAtIso,
      message,
      classifySourceError(message),
    );
    return { source: source.key(), ok: false, itemCount: 0, error: message };
  }
  if (pendingClusterUpdates.length > 0) {
    try {
      await repo.updateItemClusters(pendingClusterUpdates);
    } catch {
      // Pool rows may already carry the assignments from the saveSnapshot
      // coalesce; failing to persist a retroactive backfill is not worth
      // failing an otherwise-successful refresh.
    }
  }
  return { source: source.key(), ok: true, itemCount: items.length };
}

/**
 * Turns the stored observation history for this snapshot into 24h/7d deltas
 * before it is saved. Best effort: any read failure leaves the metadata
 * untouched, so the refresh still saves and cards keep rendering without the
 * new fields.
 */
async function applySnapshotMomentum(
  sourceKey: string,
  items: FeedItem[],
  repo: FeedRepository,
  nowIso: string,
): Promise<void> {
  const tracked = items.filter((item) => momentumValue(item) !== undefined);
  if (tracked.length === 0) return;
  try {
    const now = Date.parse(nowIso);
    const sinceIso = new Date(now - MOMENTUM_HISTORY_WINDOW_MS).toISOString();
    const history = await repo.listItemStatHistory(
      sourceKey,
      tracked.map((item) => item.externalId),
      sinceIso,
    );
    for (const item of tracked) {
      applyMomentumDeltas(item, history.get(item.externalId) ?? [], nowIso);
    }
  } catch {
    // History is an enhancement; never fail an otherwise-successful refresh.
  }
}

/**
 * Assigns cluster ids to the current snapshot before it is saved. Existing
 * cluster ids are carried forward from the recent pool (never recomputed),
 * which is what keeps history stable; the pool's unclustered duplicates are
 * backfilled in the same pass and returned for a follow-up update. Best
 * effort: any failure leaves the snapshot unclustered rather than failing
 * the refresh.
 */
async function assignSnapshotClusters(
  items: FeedItem[],
  embeddings: Map<string, number[]>,
  repo: FeedRepository,
  config: RefreshClusterConfig,
): Promise<PendingClusterUpdate[]> {
  try {
    const pool = await repo.listClusterPool(
      config.poolSize ?? DEFAULT_CLUSTER_POOL_SIZE,
    );
    if (pool.length === 0) return [];
    const poolByKey = new Map(pool.map((item) => [itemKey(item), item]));
    for (const item of items) {
      const stored = poolByKey.get(itemKey(item));
      if (!item.clusterId && stored?.clusterId) {
        item.clusterId = stored.clusterId;
      }
    }

    const snapshotKeys = new Set(items.map((item) => itemKey(item)));
    const poolItems = pool.filter((item) => !snapshotKeys.has(itemKey(item)));
    const shortlist = shortlistClusterPool(items, poolItems, config.options);
    const shortlistKeys = new Set(shortlist.map((item) => itemKey(item)));

    const embeddingTargets = new Map<
      string,
      Pick<FeedItem, "source" | "externalId">
    >();
    for (const item of [...items, ...shortlist]) {
      embeddingTargets.set(itemKey(item), {
        source: item.source,
        externalId: item.externalId,
      });
    }
    const storedEmbeddings = await repo.listItemEmbeddings([
      ...embeddingTargets.values(),
    ]);

    const candidates: ClusterCandidate[] = [
      ...shortlist.map((item) => ({
        item,
        embedding: storedEmbeddings.get(itemKey(item)) ?? null,
      })),
      // Not shortlisted means no title can reach the overlap threshold, so
      // its embedding would never be used — keep it as an anchor only.
      ...poolItems
        .filter((item) => !shortlistKeys.has(itemKey(item)))
        .map((item) => ({ item, embedding: null })),
      ...items.map((item) => ({
        item,
        embedding:
          embeddings.get(itemKey(item)) ??
          storedEmbeddings.get(itemKey(item)) ??
          null,
      })),
    ];
    const assignments = assignClusters(candidates, config.options);

    for (const item of items) {
      const assignment = assignments.get(itemKey(item));
      if (assignment) item.clusterId = assignment.clusterId;
    }

    const updates: PendingClusterUpdate[] = [];
    for (const [key, assignment] of assignments) {
      if (snapshotKeys.has(key)) continue;
      const poolItem = poolByKey.get(key);
      if (!poolItem || poolItem.clusterId) continue;
      updates.push({
        source: poolItem.source,
        externalId: poolItem.externalId,
        clusterId: assignment.clusterId,
      });
    }
    return updates;
  } catch {
    return [];
  }
}

/**
 * Embeds only the items in this batch that don't already have a stored
 * embedding (per repo.listEmbeddedKeys), in one batched call — so a
 * source's ~20 mostly-unchanged trending items don't get re-embedded every
 * hourly refresh. Embedding is best-effort: any failure here (transport,
 * or the embedder returning fewer vectors than requested) yields an empty
 * map rather than throwing, so it never blocks saveSnapshot — unembedded
 * items simply sink to the end of similarity-ranked results until a later
 * refresh succeeds.
 */
async function embedNewItems(
  sourceKey: string,
  items: FeedItem[],
  repo: FeedRepository,
  embedder: Embedder,
): Promise<Map<string, number[]>> {
  const alreadyEmbedded = await repo.listEmbeddedKeys(
    sourceKey,
    items.map((item) => item.externalId),
  );
  const unembedded = items.filter(
    (item) => !alreadyEmbedded.has(item.externalId),
  );
  if (unembedded.length === 0) return new Map();
  try {
    const vectors = await embedder.embed(unembedded.map(textForEmbedding));
    const out = new Map<string, number[]>();
    unembedded.forEach((item, i) => {
      const vector = vectors[i];
      if (vector) out.set(itemKey(item), vector);
    });
    return out;
  } catch {
    return new Map();
  }
}

/** Text embedded for similarity ranking. Exported so the platform-side
 * embedding backfill embeds text exactly like ingestion does. */
export function textForEmbedding(item: FeedItem): string {
  const summary = item.summary?.trim();
  const text = summary ? `${item.title}. ${summary}` : item.title;
  return text.slice(0, MAX_EMBEDDING_TEXT_LENGTH);
}

export async function dashboard(
  sources: Source[],
  repo: FeedRepository,
  limit: number,
): Promise<SourceSnapshot[]> {
  const states = await repo.listSourceStates();
  return Promise.all(
    sources.map(async (source) => {
      const state = states[source.key()] ?? {
        source: source.key(),
        itemCount: 0,
      };
      const items = await repo.getCurrentItems(source.key(), limit);
      return {
        source: source.key(),
        label: source.label(),
        homepageUrl: source.homepageUrl(),
        lastAttemptAt: state.lastAttemptAt,
        lastSuccessAt: state.lastSuccessAt,
        lastError: state.lastError,
        itemCount: state.itemCount,
        items,
      };
    }),
  );
}

export async function feedItems(
  repo: FeedRepository,
  limit: number,
  offset: number,
  source: string,
  sources: string[],
  searchQuery: string,
  sort: FeedSort = "date",
): Promise<{ items: FeedItem[]; hasNext: boolean }> {
  const fetchLimit = limit > 0 ? limit + 1 : limit;
  let items = await repo.listFeedItems(
    fetchLimit,
    offset,
    source,
    sources,
    searchQuery,
    sort,
  );
  let hasNext = false;
  if (limit > 0 && items.length > limit) {
    hasNext = true;
    items = items.slice(0, limit);
  }
  return { items, hasNext };
}

/** Embedding pool semantic search reads, mirroring the "For You" full-pool
 * cap ("the dataset is small"); it also bounds D1 rows-read per request. */
export const SEARCH_POOL_LIMIT = 500;
/** Candidates each retriever contributes to the fusion, best first. */
export const SEARCH_CANDIDATE_LIMIT = 100;

export interface SearchFeedParams {
  limit: number;
  offset: number;
  source: string;
  sources: string[];
  query: string;
  mode: SearchMode;
  /** Feed ordering for the lexical/LIKE path; fused hybrid and semantic
   * rankings use relevance order instead. */
  sort?: FeedSort;
}

/** Whether one retriever contributed, found nothing, was unavailable, or
 * was not attempted for the requested mode. */
export type SearchPathStatus = "ok" | "empty" | "unavailable" | "skipped";

/** Which stage failed: the FTS5/D1 lexical query, the embedding model, or
 * the D1 ranking-pool read on the semantic path. */
export type SearchFailureKind = "fts" | "ai" | "d1";

export interface SearchPathFailure {
  kind: SearchFailureKind;
  message: string;
}

/** Per-retriever outcome for platform-side logging. This never reaches the
 * client; the JSON payload only carries `mode` and `ranking`. */
export interface SearchDiagnostics {
  lexical: SearchPathStatus;
  semantic: SearchPathStatus;
  failures: SearchPathFailure[];
}

export interface SearchFeedResult {
  items: FeedItem[];
  hasNext: boolean;
  ranking: SearchRanking;
  diagnostics: SearchDiagnostics;
}

interface RetrieverOutcome {
  items: FeedItem[];
  status: SearchPathStatus;
  failure?: SearchPathFailure;
}

const SKIPPED_RETRIEVER: RetrieverOutcome = { items: [], status: "skipped" };

/**
 * Hybrid search over the stored feed (issue #44). Hybrid mode fuses the
 * FTS5 BM25 ranking with embedding similarity over the stored pool;
 * semantic mode uses only the embeddings; lexical mode is the original
 * LIKE search. Each non-lexical mode degrades path by path — a failed
 * embedder leaves the FTS ranking, a failed FTS index leaves the semantic
 * ranking, and when nothing is retrieved the caller gets the LIKE scan,
 * which needs neither.
 *
 * `ranking` names the retriever(s) that actually contributed candidates,
 * so an empty semantic pool is reported as lexical rather than hybrid;
 * `diagnostics` carries the per-retriever status and failure details for
 * the platform to log. `embedder` is null when the platform decided not to
 * spend an embedding call (rate limit, tiny query, AI binding disabled),
 * which is treated the same as an embedding failure.
 */
export async function searchFeedItems(
  repo: FeedRepository,
  embedder: Embedder | null,
  params: SearchFeedParams,
  nowMs = Date.now(),
): Promise<SearchFeedResult> {
  const { limit, offset, source, sources, query, mode } = params;
  const likeFallback = async (
    diagnostics: SearchDiagnostics,
  ): Promise<SearchFeedResult> => ({
    ...(await feedItems(
      repo,
      limit,
      offset,
      source,
      sources,
      query,
      params.sort,
    )),
    ranking: "lexical",
    diagnostics,
  });
  if (mode === "lexical" || query.trim() === "") {
    return likeFallback({
      lexical: "skipped",
      semantic: "skipped",
      failures: [],
    });
  }

  const lexical =
    mode === "hybrid"
      ? await tryLexicalSearch(repo, query, source, sources)
      : SKIPPED_RETRIEVER;
  const semantic = await trySemanticSearch(
    repo,
    embedder,
    query,
    source,
    sources,
  );
  const diagnostics = diagnosticsFor(lexical, semantic);

  if (mode === "semantic") {
    return semantic.status === "ok"
      ? finishSearch(params, lexical, semantic, "semantic", nowMs)
      : likeFallback(diagnostics);
  }

  if (lexical.status === "ok" && semantic.status === "ok") {
    return finishSearch(params, lexical, semantic, "hybrid", nowMs);
  }
  // Report only the retriever(s) that actually contributed candidates: an
  // empty semantic pool must not masquerade as a hybrid result, or the
  // platform would cache a permanently degraded order for hours.
  if (lexical.status === "ok") {
    return finishSearch(params, lexical, semantic, "lexical", nowMs);
  }
  if (semantic.status === "ok") {
    return finishSearch(params, lexical, semantic, "semantic", nowMs);
  }
  // Nothing was retrieved: FTS5's prefix terms can miss mid-word matches
  // (e.g. "inyg" in "TinyGo") that the LIKE scan finds, so the historical
  // lexical path remains the safety net.
  return likeFallback(diagnostics);
}

async function tryLexicalSearch(
  repo: FeedRepository,
  query: string,
  source: string,
  sources: string[],
): Promise<RetrieverOutcome> {
  try {
    const items = await repo.searchItemsByFts(
      query,
      SEARCH_CANDIDATE_LIMIT,
      source,
      sources,
    );
    return items.length > 0
      ? { items, status: "ok" }
      : { items: [], status: "empty" };
  } catch (error) {
    return {
      items: [],
      status: "unavailable",
      failure: searchFailure("fts", error),
    };
  }
}

async function trySemanticSearch(
  repo: FeedRepository,
  embedder: Embedder | null,
  query: string,
  source: string,
  sources: string[],
): Promise<RetrieverOutcome> {
  // One-character queries are noise for an embedding model; the client
  // already waits for two.
  if (!embedder || query.trim().length < 2) return SKIPPED_RETRIEVER;

  let vector: number[] | undefined;
  try {
    const [first] = await embedder.embed([query]);
    vector = first;
  } catch (error) {
    return {
      items: [],
      status: "unavailable",
      failure: searchFailure("ai", error),
    };
  }
  if (!vector || vector.length === 0) return { items: [], status: "empty" };

  let pool: { items: FeedItem[]; embeddings: Map<string, number[]> };
  try {
    pool = await repo.listFeedItemsForRanking(
      SEARCH_POOL_LIMIT,
      source,
      sources,
    );
  } catch (error) {
    return {
      items: [],
      status: "unavailable",
      failure: searchFailure("d1", error),
    };
  }
  if (pool.items.length === 0) return { items: [], status: "empty" };

  const ranked = rankBySimilarity(pool.items, pool.embeddings, vector)
    .filter((item) => pool.embeddings.has(itemKey(item)))
    .slice(0, SEARCH_CANDIDATE_LIMIT);
  return ranked.length > 0
    ? { items: ranked, status: "ok" }
    : { items: [], status: "empty" };
}

function diagnosticsFor(
  lexical: RetrieverOutcome,
  semantic: RetrieverOutcome,
): SearchDiagnostics {
  const failures: SearchPathFailure[] = [];
  if (lexical.failure) failures.push(lexical.failure);
  if (semantic.failure) failures.push(semantic.failure);
  return { lexical: lexical.status, semantic: semantic.status, failures };
}

function searchFailure(
  kind: SearchFailureKind,
  error: unknown,
): SearchPathFailure {
  return { kind, message: errorMessage(error).slice(0, 300) };
}

function finishSearch(
  params: SearchFeedParams,
  lexical: RetrieverOutcome,
  semantic: RetrieverOutcome,
  ranking: SearchRanking,
  nowMs: number,
): SearchFeedResult {
  const candidates = mergeSearchCandidates(lexical.items, semantic.items);
  const fused = fuseSearchResults(
    candidates,
    lexical.items.map(itemKey),
    semantic.items.map(itemKey),
    { nowMs },
  );
  // Same collapse as the server-rendered All view: one card per story
  // cluster, while explicit source views keep every stored item.
  const ordered = params.source === "" ? collapseClusterItems(fused) : fused;
  const page = paginate(ordered, params.limit, params.offset);
  return {
    items: page,
    hasNext:
      params.limit > 0 && params.offset + page.length < ordered.length,
    ranking,
    diagnostics: diagnosticsFor(lexical, semantic),
  };
}

function mergeSearchCandidates(...groups: ReadonlyArray<FeedItem[]>): FeedItem[] {
  const seen = new Set<string>();
  const out: FeedItem[] = [];
  for (const group of groups) {
    for (const item of group) {
      const key = itemKey(item);
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(item);
    }
  }
  return out;
}

export async function healthPayload(
  sources: Source[],
  repo: FeedRepository,
): Promise<Record<string, unknown>> {
  const [snapshots, total] = await Promise.all([
    dashboard(sources, repo, 1),
    repo.countTotalItems(),
  ]);
  return {
    status: "ok",
    total_items: total,
    sources: snapshots.map((snapshot) => ({
      source: snapshot.source,
      last_attempt_at: snapshot.lastAttemptAt ?? null,
      last_success_at: snapshot.lastSuccessAt ?? null,
      last_error: snapshot.lastError ?? null,
      item_count: snapshot.itemCount,
    })),
  };
}

/** Wire shape for a card, shared by GET /api/items and the MCP tools so both
 * surfaces expose identical item objects. */
export function cardsToJson(cards: CardView[]) {
  return cards.map((card) => ({
    source: card.source,
    index: card.index,
    title: card.title,
    url: card.url,
    comments_url: card.commentsUrl ?? null,
    brief: card.brief ?? null,
    brief_prefix: card.briefPrefix ?? null,
    brief_suffix: card.briefSuffix ?? null,
    brief_date_iso: card.briefDateIso ?? null,
    brief_date_kind: card.briefDateKind,
    host: card.host,
    also_on: card.alsoOn,
    momentum: card.momentum
      ? {
          d24: card.momentum.d24 ?? null,
          d7d: card.momentum.d7d ?? null,
        }
      : null,
    duplicates: card.duplicates.map((duplicate) => ({
      source: duplicate.source,
      title: duplicate.title,
      url: duplicate.url,
      host: duplicate.host,
      comments_url: duplicate.commentsUrl ?? null,
    })),
  }));
}

export function buildCards(items: FeedItem[], offset: number): CardView[] {
  return items.map((item, i) => {
    const briefPrefix = cardBriefPrefix(item);
    const briefSuffix = cardBriefSuffix(item);
    const [briefDateIso, briefDateKind] = cardDateParts(item);
    const momentum = cardMomentum(item);
    const duplicates = (item.duplicates ?? []).map((duplicate) => ({
      source: duplicate.source,
      title: duplicate.title,
      url: duplicate.url,
      host: hostLabel(duplicate.url),
      commentsUrl: duplicate.commentsUrl,
    }));
    return {
      source: item.source,
      index: offset + i + 1,
      title: item.title,
      url: item.url,
      commentsUrl: item.commentsUrl,
      brief: composeBrief(
        briefPrefix,
        briefDateIso,
        briefDateKind,
        briefSuffix,
      ),
      briefPrefix,
      briefSuffix,
      briefDateIso,
      briefDateKind,
      host: hostLabel(item.url),
      alsoOn: [
        ...new Set(
          duplicates
            .map((duplicate) => duplicate.source)
            .filter((source) => source !== item.source),
        ),
      ],
      duplicates,
      ...(momentum ? { momentum } : {}),
    };
  });
}

export function buildErrors(
  snapshots: ReadonlyArray<
    Pick<SourceSnapshot, "source" | "label" | "lastError">
  >,
): ErrorView[] {
  return snapshots
    .filter((snapshot) => (snapshot.lastError ?? "").trim() !== "")
    .map((snapshot) => ({
      source: snapshot.source,
      label: snapshot.label,
      error: snapshot.lastError as string,
    }));
}

function cardBriefPrefix(item: FeedItem): string | undefined {
  const fragments = cardStatFragments(item);
  return fragments.length === 0 ? undefined : fragments.join(" · ");
}

function cardBriefSuffix(item: FeedItem): string | undefined {
  switch (item.source) {
    case "hackernews":
      return undefined;
    case "github": {
      const summary = normalizedSummary(item.summary);
      if (summary) return summary;
      const language = metadataString(item.metadata, "language");
      return language
        ? `Trending ${language} repository on GitHub`
        : "Trending repository on GitHub";
    }
    case "huggingface": {
      const summary = normalizedSummary(item.summary);
      if (summary) return summary;
      if (item.author && item.author.trim() !== "") return item.author.trim();
      return "Trending paper on Hugging Face";
    }
    default:
      return normalizedSummary(item.summary);
  }
}

function cardStatFragments(item: FeedItem): string[] {
  const fragments: string[] = [];
  switch (item.source) {
    case "hackernews": {
      if (item.score != null) fragments.push(`${item.score} points`);
      const comments = metadataInt(item.metadata, "comments_count");
      if (comments != null) fragments.push(`${comments} comments`);
      break;
    }
    case "github": {
      const stars = metadataInt(item.metadata, "total_stars");
      if (stars != null) fragments.push(`${formatCount(stars)} stars`);
      const forks = metadataInt(item.metadata, "forks");
      if (forks != null) fragments.push(`${formatCount(forks)} forks`);
      break;
    }
    case "huggingface":
      if (item.score != null)
        fragments.push(`${formatCount(item.score)} upvotes`);
      break;
  }
  return fragments;
}

function cardDateParts(item: FeedItem): [string | undefined, string] {
  if (item.publishedAt) return [item.publishedAt, "published"];
  if (item.fetchedAt) return [item.fetchedAt, "fetched"];
  return [undefined, ""];
}

function composeBrief(
  prefix: string | undefined,
  dateIso: string | undefined,
  dateKind: string,
  suffix: string | undefined,
): string | undefined {
  const parts: string[] = [];
  if (prefix && prefix.trim() !== "") parts.push(prefix.trim());
  const fallback = cardDateLabelFromParts(dateIso, dateKind);
  if (fallback !== "") parts.push(fallback);
  const joined = parts.join(" · ");
  if (suffix && suffix.trim() !== "") {
    const text = suffix.trim();
    return joined !== "" ? `${joined} - ${text}` : text;
  }
  return joined === "" ? undefined : joined;
}

function cardDateLabelFromParts(
  dateIso: string | undefined,
  dateKind: string,
): string {
  if (!dateIso || dateIso.trim() === "") return "";
  const parsedMs = Date.parse(dateIso);
  if (Number.isNaN(parsedMs)) return "";
  let verb: string;
  if (dateKind === "published") verb = "Published";
  else if (dateKind === "fetched") verb = "Fetched";
  else return "";
  return `${verb} ${formatMonthDayYear(new Date(parsedMs))}`;
}

function formatMonthDayYear(date: Date): string {
  const months = [
    "Jan",
    "Feb",
    "Mar",
    "Apr",
    "May",
    "Jun",
    "Jul",
    "Aug",
    "Sep",
    "Oct",
    "Nov",
    "Dec",
  ];
  return `${months[date.getUTCMonth()]} ${date.getUTCDate()}, ${date.getUTCFullYear()}`;
}

function normalizedSummary(summary: string | undefined): string | undefined {
  if (!summary || summary.trim() === "") return undefined;
  return summary.split(/\s+/).filter(Boolean).join(" ");
}

/** Human-readable host for a stored item URL, shared by card rendering and
 * the related-reading API. */
export function hostLabel(rawUrl: string): string {
  let trimmed = rawUrl.trim();
  trimmed = trimmed.replace(/^https:\/\//, "").replace(/^http:\/\//, "");
  const host = (trimmed.split("/", 1)[0] ?? "")
    .toLowerCase()
    .replace(/^www\./, "");
  return host === "" ? rawUrl : host;
}

function metadataInt(
  metadata: Record<string, unknown>,
  key: string,
): number | undefined {
  const value = metadata[key];
  return typeof value === "number" ? value : undefined;
}

function metadataString(
  metadata: Record<string, unknown>,
  key: string,
): string | undefined {
  const value = metadata[key];
  if (typeof value !== "string" || value.trim() === "") return undefined;
  return value;
}

function formatCount(value: number): string {
  if (value === 0) return "0";
  const negative = value < 0;
  let digits = String(Math.abs(value));
  const parts: string[] = [];
  while (digits.length > 3) {
    parts.unshift(digits.slice(-3));
    digits = digits.slice(0, -3);
  }
  parts.unshift(digits);
  const joined = parts.join(",");
  return negative ? `-${joined}` : joined;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
