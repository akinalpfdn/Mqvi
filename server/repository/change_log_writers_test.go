package repository

import (
	"go/ast"
	"go/parser"
	"go/token"
	"io/fs"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"testing"
)

// writesMessages matches SQL that changes what a reader sees of a message, and a write whose table is only known at
// run time.
var writesMessages = regexp.MustCompile(`(?i)\b(INSERT(\s+OR\s+\w+)?\s+INTO|REPLACE\s+INTO|UPDATE|DELETE\s+FROM)\s+` +
	`(messages|dm_messages|reactions|dm_reactions|pinned_messages|attachments|dm_attachments|message_mentions|message_role_mentions)\b` +
	`|\b(INSERT(\s+OR\s+\w+)?\s+INTO|REPLACE\s+INTO|UPDATE|DELETE\s+FROM)\s+$`)

// messageWriters names, for every function holding such SQL, the functions that record the change in the same
// transaction. A new writer fails the test until its record is named here.
var messageWriters = map[string][]string{
	"insertMessage":                           {"sqliteMessageRepo.Create"},
	"updateMessage":                           {"sqliteMessageRepo.Update"},
	"sqliteMessageRepo.Delete":                {"sqliteMessageRepo.Delete"},
	"sqliteAttachmentRepo.Create":             {"sqliteMessageRepo.Create"},
	"sqliteMentionRepo.SaveMentions":          {"sqliteMessageRepo.Create", "sqliteMessageRepo.Update"},
	"sqliteMentionRepo.DeleteByMessageID":     {"sqliteMessageRepo.Update"},
	"sqliteRoleMentionRepo.SaveRoleMentions":  {"sqliteMessageRepo.Create", "sqliteMessageRepo.Update"},
	"sqliteRoleMentionRepo.DeleteByMessageID": {"sqliteMessageRepo.Update"},
	"toggleReaction":                          {"toggleReaction"},
	"sqlitePinRepo.Pin":                       {"sqlitePinRepo.Pin"},
	"sqlitePinRepo.Unpin":                     {"sqlitePinRepo.Unpin"},
	"insertDMMessage":                         {"createDMMessage"},
	"insertDMAttachment":                      {"createDMMessage"},
	"updateDMMessage":                         {"sqliteDMRepo.changeMessage"},
	"setDMPinned":                             {"sqliteDMRepo.changeMessage", "sqliteDMRepo.UnpinMessage"},
	"sqliteDMRepo.DeleteMessage":              {"sqliteDMRepo.DeleteMessage"},
	"sqliteUserRepo.DeleteAllMessagesByUser":  {"sqliteUserRepo.DeleteAllMessagesByUser"},
	// Reactions and pins. The mentions of the deleted user go unrecorded: no one else is shown them.
	"sqliteUserRepo.HardDeleteUser": {"recordRelationsLoss"},
	// The conversation goes with its messages and its log.
	"sqliteDMRepo.DeleteChannel": nil,
	// The logs' own tables.
	"changeLog.record":      nil,
	"changeLog.recordWhere": nil,
	"changeLog.prune":       nil,
}

// A message changed without a row in the change log is a change no client that missed its event can ever learn of.
func TestEveryWriteOfAMessage_IsRecordedInTheChangeLog(t *testing.T) {
	writers, recorders := map[string]string{}, map[string]bool{}
	err := filepath.WalkDir("..", func(path string, entry fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		if entry.IsDir() {
			if entry.Name() == "testutil" || entry.Name() == "data" {
				return filepath.SkipDir
			}
			return nil
		}
		if !strings.HasSuffix(path, ".go") || strings.HasSuffix(path, "_test.go") {
			return nil
		}
		file, err := parser.ParseFile(token.NewFileSet(), path, nil, 0)
		if err != nil {
			return err
		}
		for _, decl := range file.Decls {
			name := path
			if fn, ok := decl.(*ast.FuncDecl); ok {
				name = functionName(fn)
			}
			ast.Inspect(decl, func(n ast.Node) bool {
				switch n := n.(type) {
				case *ast.BasicLit:
					if text, err := strconv.Unquote(n.Value); n.Kind == token.STRING && err == nil && writesMessages.MatchString(text) {
						writers[name] = path
					}
				case *ast.SelectorExpr:
					if n.Sel.Name == "record" || n.Sel.Name == "recordWhere" {
						recorders[name] = true
					}
				}
				return true
			})
		}
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}

	for writer, path := range writers {
		recordedBy, known := messageWriters[writer]
		if !known {
			t.Errorf("%s (%s) writes messages: record the change in its transaction and name the recorder here", writer, path)
		}
		for _, recorder := range recordedBy {
			if !recorders[recorder] {
				t.Errorf("%s relies on %s to record its change, which records nothing", writer, recorder)
			}
		}
	}
	for writer := range messageWriters {
		if _, found := writers[writer]; !found {
			t.Errorf("%s no longer writes messages: take it off the list", writer)
		}
	}
}

func functionName(fn *ast.FuncDecl) string {
	if fn.Recv == nil {
		return fn.Name.Name
	}
	receiver := fn.Recv.List[0].Type
	if star, ok := receiver.(*ast.StarExpr); ok {
		receiver = star.X
	}
	if ident, ok := receiver.(*ast.Ident); ok {
		return ident.Name + "." + fn.Name.Name
	}
	return fn.Name.Name
}
