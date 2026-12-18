#!/bin/sh
set -eu
: "${SQL_PASSWORD:?Database password is required}"
for database in temporal temporal_visibility; do
  temporal-sql-tool --plugin postgres12 --ep postgres -p 5432 -u temporal --db "$database" setup-schema -v 0.0
  if [ "$database" = temporal ]; then
    schema=/etc/temporal/schema/postgresql/v12/temporal/versioned
  else
    schema=/etc/temporal/schema/postgresql/v12/visibility/versioned
  fi
  temporal-sql-tool --plugin postgres12 --ep postgres -p 5432 -u temporal --db "$database" update-schema -d "$schema"
done
