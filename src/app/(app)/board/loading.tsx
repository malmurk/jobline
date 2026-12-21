import { STAGE_LABELS, STAGES } from "@/domain/stages";

/** The shape of the board while its jobs are on the way. */
export default function BoardLoading() {
  return (
    <div className="waiting" role="status">
      <span className="vh">Loading the board</span>
      <div className="signs" aria-hidden="true"><div className="sign sign-green money-sign"><div /></div><div className="sign sign-white late-sign"><div /></div></div>
      <div className="filters" aria-hidden="true" />
      <div className="board" aria-hidden="true">
        {STAGES.map((s) => <div key={s} data-stage={s} data-open={s === "in_production" || undefined}><p className="post">{STAGE_LABELS[s]}</p>{s !== "closed" && <ul className="cards"><li className="job" /><li className="job" /><li className="job" /></ul>}</div>)}
      </div>
    </div>
  );
}
