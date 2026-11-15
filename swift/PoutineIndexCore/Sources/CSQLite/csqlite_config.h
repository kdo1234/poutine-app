/* Compile options of the vendored SQLite: those of Electron's node:sqlite build (the desktop
   index service's SQLite), so both device-index owners run one SQLite with one feature set and
   one query planner. sqlite-version.json lists what `PRAGMA compile_options` must report, as
   Electron's build reports it; PoutineSQLiteTests compares the two. Everything not set here is
   SQLite's default, which is also Electron's (the DEFAULT_* and MAX_* values the pragma lists).
   Extension loading stays compiled in (no SQLITE_OMIT_LOAD_EXTENSION); SQLiteConnection keeps
   it disabled at runtime. */
#ifndef POUTINE_CSQLITE_CONFIG_H
#define POUTINE_CSQLITE_CONFIG_H

#define SQLITE_THREADSAFE 1
#define SQLITE_ENABLE_COLUMN_METADATA 1
#define SQLITE_ENABLE_DBSTAT_VTAB 1
#define SQLITE_ENABLE_FTS3 1
#define SQLITE_ENABLE_FTS3_PARENTHESIS 1
#define SQLITE_ENABLE_FTS5 1
#define SQLITE_ENABLE_GEOPOLY 1
#define SQLITE_ENABLE_MATH_FUNCTIONS 1
#define SQLITE_ENABLE_PERCENTILE 1
#define SQLITE_ENABLE_PREUPDATE_HOOK 1
#define SQLITE_ENABLE_RBU 1
#define SQLITE_ENABLE_RTREE 1
#define SQLITE_ENABLE_SESSION 1

#endif
