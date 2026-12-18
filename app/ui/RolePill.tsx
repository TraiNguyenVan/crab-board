import type { Role } from "../../shared/api";
import { cx } from "./cx";

const TONE: Record<Role, string> = {
  owner: "bg-role-owner text-on-role-owner",
  editor: "bg-role-editor text-on-role-editor",
  viewer: "bg-role-viewer text-on-role-viewer",
};

export function RolePill({ role, className }: { role: Role; className?: string }) {
  return (
    <span className={cx("inline-block flex-none rounded-full px-2 py-0.5 text-[11.5px] font-semibold capitalize leading-[1.4]", TONE[role], className)}>
      {role}
    </span>
  );
}
