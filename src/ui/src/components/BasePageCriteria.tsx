import { Fragment } from 'react';

interface BasePageCriteriaProps {
  heading?: string;
  artists?: string[];
  genres?: { name: string; mode: 'and' | 'or' }[];
  onRemoveGenre?: (genre: string) => void;
}

export default function BasePageCriteria({
  heading,
  artists,
  genres,
  onRemoveGenre,
}: BasePageCriteriaProps) {
  const hasArtists = artists && artists.length > 0;
  const hasGenres = genres && genres.length > 0;

  if (!heading && !hasArtists && !hasGenres) return null;

  return (
    <div className="PageCriteria">
      {heading && (
        <span className="GenreTag GenreTag-heading PageCriteria-heading">{heading}</span>
      )}
      {hasArtists && artists.map((a) => (
        <span key={a} className="GenreTag GenreTag-heading PageCriteria-artist">
          {a}
        </span>
      ))}
      {hasGenres && genres.map((g, i) => (
        <Fragment key={g.name}>
          {i > 0 && g.mode === 'or' && <span className="or-separator">or</span>}
          <span
            className={`genre-pill${g.mode === 'or' ? ' genre-pill--or' : ' genre-pill--and'}`}
            onClick={() => onRemoveGenre?.(g.name)}
            title={`Remove ${g.name}`}
          >
            {g.name}
          </span>
        </Fragment>
      ))}
    </div>
  );
}
