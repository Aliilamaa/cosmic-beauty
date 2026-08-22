export default function UnavailableSection({ title }) {
  return (
    <section className="panel empty-panel">
      <h2>{title}</h2>
      <p>This section will become available in a later approved phase.</p>
    </section>
  );
}
