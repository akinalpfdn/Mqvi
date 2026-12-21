package services

import (
	"context"
	"errors"
	"fmt"
	"time"

	"github.com/akinalp/mqvi/models"
	"github.com/akinalp/mqvi/pkg/ctxkeys"
	"github.com/livekit/protocol/livekit"
	lksdk "github.com/livekit/server-sdk-go/v2"
)

type CallInstanceStore interface {
	GetPlatformInstanceForRegion(context.Context, string) (*models.LiveKitInstance, error)
	GetByID(context.Context, string) (*models.LiveKitInstance, error)
	ListPlatformInstances(context.Context) ([]models.LiveKitInstance, error)
}

type platformCallRooms struct {
	store CallInstanceStore
	key   []byte
}

// Validate the local platform registration before allowing calls to ring.
// Resolve again on issuance so placement still follows the caller's region.
func NewCallRooms(ctx context.Context, store CallInstanceStore, key []byte) (CallRooms, error) {
	rooms := &platformCallRooms{store: store, key: key}
	if _, err := rooms.resolve(ctx, ""); err != nil {
		return nil, err
	}
	return rooms, nil
}

func (r *platformCallRooms) credentials(inst *models.LiveKitInstance) (*roomCredentials, error) {
	if inst == nil || !inst.IsPlatformManaged || inst.ID == "" || inst.URL == "" {
		return nil, errors.New("invalid platform call instance")
	}
	creds, err := credentialsFrom(inst, r.key)
	if err != nil {
		return nil, err
	}
	if creds.APIKey == "" || creds.APISecret == "" {
		return nil, errors.New("missing platform credentials")
	}
	return creds, nil
}

func (r *platformCallRooms) resolve(ctx context.Context, id string) (*roomCredentials, error) {
	var inst *models.LiveKitInstance
	var err error
	if id == "" {
		region, _ := ctx.Value(ctxkeys.ClientRegion).(string)
		if region == models.RegionUnknown {
			region = ""
		}
		inst, err = r.store.GetPlatformInstanceForRegion(ctx, region)
	} else {
		inst, err = r.store.GetByID(ctx, id)
	}
	if err != nil {
		return nil, fmt.Errorf("load platform call instance: %w", err)
	}
	if id != "" && (inst == nil || inst.ID != id) {
		return nil, errors.New("wrong call instance")
	}
	return r.credentials(inst)
}

func (r *platformCallRooms) ensure(ctx context.Context, creds *roomCredentials, name string) error {
	return createPlatformRoom(ctx, creds, name)
}

// With room.auto_create disabled, only the backend has room creation rights.
// Sending just the name preserves the SFU defaults and any existing room.
func createPlatformRoom(ctx context.Context, creds *roomCredentials, name string) error {
	if !creds.platformManaged {
		return errors.New("expected a platform room")
	}
	rpc, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()
	client := lksdk.NewRoomServiceClient(creds.URL, creds.APIKey, creds.APISecret)
	room, err := client.CreateRoom(roomRPCContext(rpc), &livekit.CreateRoomRequest{Name: name})
	if err != nil {
		return fmt.Errorf("create LiveKit room: %w", err)
	}
	if room.GetName() != name {
		return errors.New("unexpected LiveKit room name")
	}
	return nil
}

func (r *platformCallRooms) delete(ctx context.Context, room callRoom) error {
	creds, err := r.resolve(ctx, room.instanceID)
	if err != nil {
		return err
	}
	client := lksdk.NewRoomServiceClient(creds.URL, creds.APIKey, creds.APISecret)
	_, err = client.DeleteRoom(roomRPCContext(ctx), &livekit.DeleteRoomRequest{Room: room.name})
	if err != nil && !isLiveKitNotFound(err) {
		return fmt.Errorf("delete call room: %w", err)
	}
	return nil
}

func (r *platformCallRooms) list(ctx context.Context) ([]callRoom, error) {
	readCtx, cancel := context.WithTimeout(ctx, 5*time.Second)
	instances, err := r.store.ListPlatformInstances(readCtx)
	cancel()
	if err != nil {
		return nil, err
	}
	var rooms []callRoom
	var failed error
	for i := range instances {
		if ctx.Err() != nil {
			return rooms, ctx.Err()
		}
		creds, err := r.credentials(&instances[i])
		if err != nil {
			failed = err
			continue
		}
		client := lksdk.NewRoomServiceClient(creds.URL, creds.APIKey, creds.APISecret)
		rpc, cancel := context.WithTimeout(ctx, 5*time.Second)
		res, err := client.ListRooms(roomRPCContext(rpc), &livekit.ListRoomsRequest{})
		cancel()
		if err != nil {
			failed = err
			continue
		}
		for _, room := range res.Rooms {
			rooms = append(rooms, callRoom{instanceID: creds.InstanceID, name: room.Name})
		}
	}
	return rooms, failed
}

func (r *platformCallRooms) exists(ctx context.Context, creds *roomCredentials, name string) (bool, error) {
	rpc, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()
	client := lksdk.NewRoomServiceClient(creds.URL, creds.APIKey, creds.APISecret)
	res, err := client.ListRooms(roomRPCContext(rpc), &livekit.ListRoomsRequest{Names: []string{name}})
	if err != nil {
		return false, err
	}
	for _, room := range res.Rooms {
		if room.Name == name {
			return true, nil
		}
	}
	return false, nil
}

func (r *platformCallRooms) participants(ctx context.Context, room callRoom) ([]string, error) {
	creds, err := r.resolve(ctx, room.instanceID)
	if err != nil {
		return nil, err
	}
	client := lksdk.NewRoomServiceClient(creds.URL, creds.APIKey, creds.APISecret)
	res, err := client.ListParticipants(roomRPCContext(ctx), &livekit.ListParticipantsRequest{Room: room.name})
	if err != nil {
		return nil, err
	}
	users := make([]string, 0, len(res.Participants))
	for _, p := range res.Participants {
		users = append(users, p.Identity)
	}
	return users, nil
}

// Remove only the departing media connection. A normal client can have
// disconnected before the hangup reaches us. Old tokens remain valid, so
// group calls also check subsequent joins against the active participants.
func (r *platformCallRooms) removeParticipant(ctx context.Context, room callRoom, user string) error {
	creds, err := r.resolve(ctx, room.instanceID)
	if err != nil {
		return err
	}
	client := lksdk.NewRoomServiceClient(creds.URL, creds.APIKey, creds.APISecret)
	_, err = client.RemoveParticipant(roomRPCContext(ctx), &livekit.RoomParticipantIdentity{
		Room: room.name, Identity: user,
	})
	if err != nil && !isLiveKitNotFound(err) {
		return fmt.Errorf("remove group call participant: %w", err)
	}
	return nil
}
