import { useState, type ReactNode } from "react";
import { resolveAssetUrl } from "../../utils/constants";
import GroupIcon from "./GroupIcon";

export default function GroupPhoto({ url, children }: { url?: string | null; children?: ReactNode }) {
  const [failed, setFailed] = useState<string>();
  return <span className="group-avatar">
    {url && failed !== url
      ? <img className="group-photo" src={resolveAssetUrl(url)} alt="" onError={() => setFailed(url)} />
      : <GroupIcon />}
    {children}
  </span>;
}
