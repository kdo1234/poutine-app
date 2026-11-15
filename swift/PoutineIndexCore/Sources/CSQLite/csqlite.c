/* The one translation unit of the vendored SQLite (README.md): the build options, the symbol
   prefix, then the unmodified amalgamation. sqlite3.c is excluded from the target's sources and
   compiled only through this file. The amalgamation is SQLite's code, not ours: its warnings
   under the package's warning flags are silenced. */
#include "csqlite_config.h"
#include "include/poutine_sqlite3_rename.generated.h"
#pragma clang diagnostic push
#pragma clang diagnostic ignored "-Weverything"
#include "sqlite3.c"
#pragma clang diagnostic pop

int poutine_csqlite_db_config_int(sqlite3 *db, int op, int value) {
  return sqlite3_db_config(db, op, value, (int *)0);
}
