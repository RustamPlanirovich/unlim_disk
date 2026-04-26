export default function Loading() {
  return (
    <>
      <style>{`
        @keyframes ud-spin {
          to { transform: rotate(360deg); }
        }
        .ud-loading-root {
          display: flex;
          align-items: center;
          justify-content: center;
          height: 100vh;
          width: 100%;
          background-color: var(--background-dark);
        }
        .ud-spinner {
          width: 48px;
          height: 48px;
          border-radius: 50%;
          border: 3px solid var(--border-color);
          border-top-color: var(--primary-accent);
          animation: ud-spin 0.8s linear infinite;
        }
      `}</style>
      <div className="ud-loading-root">
        <div className="ud-spinner" role="status" aria-label="Загрузка…" />
      </div>
    </>
  );
}
