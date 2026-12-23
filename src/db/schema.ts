import {
  bigserial,
  boolean,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  serial,
  text,
  timestamp,
  uniqueIndex,
} from "drizzle-orm/pg-core";

export type StreamQuality = { label: string; url: string; height: number | null };

export type FranimeRawSeason = {
  title?: unknown;
  episodes?: {
    title?: unknown;
    lang?: {
      vf?: { lecteurs?: string[] } | null;
      vo?: { lecteurs?: string[] } | null;
    } | null;
  }[];
};

/** Clés/valeurs de configuration (cf_clearance, User-Agent, API base, dates de sync). */
export const appSettings = pgTable("app_settings", {
  key: text("key").primaryKey(),
  value: text("value"),
  updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
});

/** Catalogue FRAnime importé (JSON complet, recherche locale sans rappeler l'API). */
export const franimeTitles = pgTable("franime_titles", {
  id: integer("id").primaryKey(),
  title: text("title").notNull(),
  titleO: text("title_o"),
  titles: jsonb("titles").$type<Record<string, string>>().notNull().default({}),
  searchText: text("search_text").notNull().default(""),
  sortKey: text("sort_key").notNull().default(""),
  poster: text("poster"),
  seasonCount: integer("season_count").notNull().default(0),
  episodeCount: integer("episode_count").notNull().default(0),
  hasVf: boolean("has_vf").notNull().default(false),
  hasVo: boolean("has_vo").notNull().default(false),
  meta: jsonb("meta").$type<Record<string, unknown>>().notNull().default({}),
  seasons: jsonb("seasons").$type<FranimeRawSeason[]>().notNull().default([]),
  syncedAt: timestamp("synced_at", { withTimezone: true }).defaultNow().notNull(),
});

/** Flux FRAnime déjà résolus (URLs signées valables quelques heures). */
export const franimeStreams = pgTable(
  "franime_streams",
  {
    id: serial("id").primaryKey(),
    animeId: integer("anime_id").notNull(),
    seasonIndex: integer("season_index").notNull(),
    episodeIndex: integer("episode_index").notNull(),
    lang: text("lang").notNull(),
    player: text("player"),
    providerUrl: text("provider_url"),
    streamUrl: text("stream_url"),
    kind: text("kind"),
    resolvedAt: timestamp("resolved_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [	
    uniqueIndex("franime_streams_slot_idx").on(
      table.animeId,
      table.seasonIndex,
      table.episodeIndex,
      table.lang,
    ),
  ],
);

/** Animes Anime-Sama mis en cache. */
export const animes = pgTable("animes", {
  slug: text("slug").primaryKey(),
  title: text("title").notNull(),
  subtitle: text("subtitle"),
  imageUrl: text("image_url"),
  kind: text("kind"),
  year: integer("year"),
  syncedAt: timestamp("synced_at", { withTimezone: true }).defaultNow().notNull(),
});

export const seasons = pgTable(
  "seasons",
  {
    animeSlug: text("anime_slug").notNull().references(() => animes.slug, { onDelete: "cascade" }),
    label: text("label").notNull(),
    path: text("path").notNull(),
    seasonNumber: integer("season_number"),
    languages: jsonb("languages").$type<string[]>().notNull().default([]),
    episodeCount: integer("episode_count").notNull().default(0),
    sortOrder: integer("sort_order").notNull().default(0),
    syncedAt: timestamp("synced_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [primaryKey({ columns: [table.animeSlug, table.path] })],
);

export const episodeLinks = pgTable("episode_links", {
  id: serial("id").primaryKey(),
  lienId: text("lien_id").notNull().unique(),
  animeSlug: text("anime_slug").notNull().references(() => animes.slug, { onDelete: "cascade" }),
  seasonPath: text("season_path").notNull(),
  lang: text("lang").notNull(),
  episodeIndex: integer("episode_index").notNull(),
  globalNumber: integer("global_number"),
  embedUrl: text("embed_url"),
  streamUrl: text("stream_url"),
  qualities: jsonb("qualities").$type<StreamQuality[]>(),
  host: text("host"),
  status: text("status").notNull().default("pending"),
  resolvedAt: timestamp("resolved_at", { withTimezone: true }).defaultNow().notNull(),
});

export const searchQueries = pgTable("search_queries", {
  id: serial("id").primaryKey(),
  query: text("query").notNull(),
  resultCount: integer("result_count").notNull().default(0),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
});

export const watchEvents = pgTable("watch_events", {
  id: bigserial("id", { mode: "number" }).primaryKey(),
  animeSlug: text("anime_slug").notNull(),
  animeTitle: text("anime_title").notNull(),
  seasonPath: text("season_path").notNull(),
  seasonLabel: text("season_label").notNull(),
  lang: text("lang").notNull(),
  globalNumber: integer("global_number"),
  episodeIndex: integer("episode_index").notNull(),
  host: text("host"),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
});
