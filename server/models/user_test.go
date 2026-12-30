package models

import (
	"encoding/json"
	"reflect"
	"slices"
	"testing"
	"time"
)

// users.language is NOT NULL DEFAULT 'en', but every INSERT names the column, so the default
// never fires and an unset field lands as "". That empty string reads as "no preference": the
// client keeps the browser locale while the profile picker and push notifications both fall
// back to English, which is how a Turkish user ends up with a Turkish UI labelled "English".
func TestCreateUserRequest_ValidateNormalizesLanguage(t *testing.T) {
	tests := []struct {
		name string
		lang string
		want string
	}{
		{"absent — an older client sends none", "", DefaultUserLanguage},
		{"unsupported", "de", DefaultUserLanguage},
		{"supported", "tr", "tr"},
		{"supported default", "en", "en"},
	}

	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			req := &CreateUserRequest{
				Username: "someone",
				Password: "hunter2hunter2",
				Language: tt.lang,
			}
			if err := req.Validate(); err != nil {
				t.Fatalf("validate: %v", err)
			}
			if req.Language != tt.want {
				t.Errorf("language = %q, want %q", req.Language, tt.want)
			}
		})
	}
}

// filledUser has a value in every field, set by reflection so a field added later is filled too.
func filledUser(t *testing.T) User {
	t.Helper()
	var user User
	v := reflect.ValueOf(&user).Elem()
	for i := range v.NumField() {
		field := v.Field(i)
		if field.Kind() == reflect.Pointer {
			field.Set(reflect.New(field.Type().Elem()))
			field = field.Elem()
		}
		switch {
		case field.Type() == reflect.TypeFor[time.Time]():
			field.Set(reflect.ValueOf(time.Unix(1, 0).UTC()))
		case field.Kind() == reflect.String:
			field.SetString("filled")
		case field.Kind() == reflect.Bool:
			field.SetBool(true)
		case field.Kind() == reflect.Int:
			field.SetInt(1)
		default:
			t.Fatalf("fill %s: a %s is new here", v.Type().Field(i).Name, field.Type())
		}
	}
	return user
}

func jsonFields(t *testing.T, v any) map[string]any {
	t.Helper()
	raw, err := json.Marshal(v)
	if err != nil {
		t.Fatal(err)
	}
	var fields map[string]any
	if err := json.Unmarshal(raw, &fields); err != nil {
		t.Fatal(err)
	}
	return fields
}

// A new field is private until it is added to the list: this fails when one reaches other people unnoticed.
func TestUserJSON_ShouldShowOthersOnlyWhatIsPublic(t *testing.T) {
	public := []string{
		"id", "username", "display_name", "avatar_url", "status", "custom_status", "deleted_at", "is_hard_deleted", "created_at",
	}
	user := filledUser(t)
	own := jsonFields(t, NewOwnUser(&user))
	for what, fields := range map[string]map[string]any{"pointer": jsonFields(t, &user), "value": jsonFields(t, user)} {
		for key, value := range fields {
			shown := value != nil && value != "" && value != false
			if shown != slices.Contains(public, key) {
				t.Errorf("%s: %s = %v, public: %v", what, key, value, !shown)
			}
			if _, ok := own[key]; !ok {
				t.Errorf("the owner does not get %s", key)
			}
		}
		if _, ok := fields["email"]; !ok {
			t.Errorf("%s: a private field lost its key; clients expect it blank", what)
		}
	}
	for key, value := range own {
		if value == nil || value == "" || value == false {
			t.Errorf("the owner gets %s = %v", key, value)
		}
	}
	if own["read_receipts"] != true || own["can_be_suggested"] != true || own["email"] != "filled" {
		t.Errorf("own account %v", own)
	}
	if _, ok := own["password_hash"]; ok || user.Email == nil || *user.Email != "filled" {
		t.Error("the password hash went out, or marshalling changed the user")
	}
}
