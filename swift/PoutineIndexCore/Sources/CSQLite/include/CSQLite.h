/* The vendored SQLite as PoutineSQLite sees it (READ-6): every API name carries the `poutine_`
   prefix (poutine_sqlite3_rename.generated.h, see README.md), and the call Swift cannot make
   itself (the variadic sqlite3_db_config) gets a fixed-arity shim. Only PoutineSQLite imports
   this module. */
#ifndef POUTINE_CSQLITE_H
#define POUTINE_CSQLITE_H

#include "poutine_sqlite3_rename.generated.h"
#include "sqlite3.h"

/* sqlite3_db_config(db, op, value, NULL) for the integer options (SQLITE_DBCONFIG_DQS_DML,
   _DQS_DDL, _DEFENSIVE, _ENABLE_LOAD_EXTENSION, ...): the C function is variadic. */
int poutine_csqlite_db_config_int(sqlite3 *db, int op, int value);

#endif
