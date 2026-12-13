import type { ReactNode } from 'react';

export default function PageTitle({ children }: { children: ReactNode }) {
  return (
    <div className="PageTitle">
      <span className="GenreTag GenreTag-heading PageTitle-text">{children}</span>
    </div>
  );
}
