import PermissionTriToggle, { type TriState } from "../../settings/PermissionTriToggle";

const ROWS: { name: string; state: TriState }[] = [
  { name: "permViewChannel", state: "allow" },
  { name: "permSendMessages", state: "deny" },
  { name: "permStream", state: "inherit" },
];

/** A channel's own permissions for one role. */
export default function PermissionsArt() {
  return (
    <div className="perm-tri-container">
      {ROWS.map(({ name, state }, index) => (
        <PermissionTriToggle key={name} permBit={index} labelKey={name} descKey={`${name}Desc`} state={state} onChange={() => {}} />
      ))}
    </div>
  );
}
