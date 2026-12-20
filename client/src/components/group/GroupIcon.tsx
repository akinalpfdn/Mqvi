import "./group.css";

export default function GroupIcon({ add = false }: { add?: boolean }) {
  return <svg aria-hidden="true" className="group-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor"
    strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
    <circle cx="9" cy="8" r="3.5" />
    <path d="M2 20v-1.5A4.5 4.5 0 0 1 6.5 14h5a4.5 4.5 0 0 1 4.5 4.5V20" />
    <path d={add ? "M19 6v6m-3-3h6" : "M16 4.7a3.5 3.5 0 0 1 0 6.6M18 14.3a4.5 4.5 0 0 1 4 4.4V20"} />
  </svg>;
}
