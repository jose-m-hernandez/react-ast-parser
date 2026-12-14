export default function Badge({ label, tone = 'default' }) {
  return <span className={`badge badge-${tone}`}>{label}</span>;
}
