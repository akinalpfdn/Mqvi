package repository

import (
	"context"
	"encoding/json"
	"fmt"

	"github.com/akinalp/mqvi/database"
)

// namesByID runs a query that selects id and name for the ids in its one parameter, a JSON list: however many there are,
// it is one query and one bound value.
func namesByID(ctx context.Context, db database.TxQuerier, query string, ids []string) (map[string]string, error) {
	names := make(map[string]string, len(ids))
	if len(ids) == 0 {
		return names, nil
	}
	list, err := json.Marshal(ids)
	if err != nil {
		return nil, fmt.Errorf("encode ids: %w", err)
	}
	rows, err := db.QueryContext(ctx, query, string(list))
	if err != nil {
		return nil, fmt.Errorf("query names: %w", err)
	}
	defer rows.Close()
	for rows.Next() {
		var id, name string
		if err := rows.Scan(&id, &name); err != nil {
			return nil, fmt.Errorf("scan name: %w", err)
		}
		names[id] = name
	}
	return names, rows.Err()
}
