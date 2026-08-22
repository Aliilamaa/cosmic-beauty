import { useAuth } from "../hooks/useAuth.js";
export default function AdminOverviewPage() {
  const { user } = useAuth();
  return (
    <section className="panel">
      <h2>Welcome, {user.name}</h2>
      <p>
        You are signed in as {user.role}. Operational information will appear in
        its approved phase.
      </p>
    </section>
  );
}
