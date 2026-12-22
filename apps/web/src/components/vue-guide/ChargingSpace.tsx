import { Button } from '@open-design/components';
import { useId } from 'react';
import { useT } from '../../i18n';
import styles from './ChargingSpace.module.css';

// The lesson owns a local sample of the Vue design. Neither the parking
// dashboard nor its saved values are loaded from a user's workspace.
const shapes = {
  back: 'M20 12H4m7-7-7 7 7 7',
  down: 'm6 9 6 6 6-6',
  bell: 'M18.5 9a6.5 6.5 0 0 0-13 0c0 6-2.5 6-2.5 8h18c0-2-2.5-2-2.5-8M10 20a2.4 2.4 0 0 0 4 0',
  pin: 'M20 10c0 5.5-8 12-8 12s-8-6.5-8-12a8 8 0 1 1 16 0ZM15 10a3 3 0 1 1-6 0 3 3 0 1 1 6 0',
  edit: 'M13 5H5a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-8M17.5 3.5a2.12 2.12 0 0 1 3 3L12 15l-4 1 1-4Z',
  refresh: 'M20 10a8 8 0 0 0-14-3L3.5 10M3.5 4v6H9M4 14a8 8 0 0 0 14 3l2.5-3m0 6v-6H15',
  clock: 'M21.5 12a9.5 9.5 0 1 1-19 0 9.5 9.5 0 1 1 19 0M12 6v6l4 2.5',
  bolt: 'M14 2 4.5 14h6L10 22l9.5-12h-6Z',
  power: 'M4 18a10 10 0 1 1 16 0H4ZM12 14l5-5M7 10l.5.5M12 7v1',
  money: 'M21.5 12a9.5 9.5 0 1 1-19 0 9.5 9.5 0 1 1 19 0M9 7.5l3 3.5 3-3.5M9 11h6m-6 3h6m-3-3v6',
  parking: 'M6 3h12a3 3 0 0 1 3 3v12a3 3 0 0 1-3 3H6a3 3 0 0 1-3-3V6a3 3 0 0 1 3-3ZM10 17V7.5h3a3 3 0 0 1 0 6h-3',
  charger: 'M2 21h15M4 21V5q0-2 2-2h6q2 0 2 2v16m0-10h1a2 2 0 0 1 2 2v3a2 2 0 0 0 4 0V8l-3-3m1 2v2l2 1M10 7l-2.5 4h3L8 15',
  monitor: 'M2 12h5l3-9 4 18 3-9h5',
};

function Glyph({ name }: { name: keyof typeof shapes }) {
  return <svg width="1.25em" height="1.25em" viewBox="0 0 24 24" fill="none" stroke="currentColor"
    strokeWidth="1.85" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d={shapes[name]} />
  </svg>;
}

// Minute readings from the example session, on a 0–60 kW scale.
const power = [0, 12, 19, 22, 30, 34, 33, 38, 40, 39, 42, 46, 47, 45, 43, 44, 48, 51,
  50, 48, 45, 46, 47, 46, 42, 39, 40, 42, 46, 47, 45, 44, 45, 49, 51, 50, 48, 46, 47, 46, 44, 43, 41.85];
const curve = power.map((value, i) => {
  const x = i * 10;
  const y = 60 - value;
  return i === 0 ? 'M0 60' : `C${x - 5} ${60 - power[i - 1]!} ${x - 5} ${y} ${x} ${y}`;
}).join(' ');

function Monitor() {
  const t = useT();
  const fill = useId();
  return <section className={styles.monitor}>
    <h3><Glyph name="monitor" />{t('vueGuide.monitor')}<small>14:42:18</small></h3>
    <div className={styles.battery}>{t('vueGuide.battery')} <b>70%</b><small>{t('vueGuide.remaining')}</small></div>
    <div className={styles.meter} role="meter" aria-label={t('vueGuide.battery')} aria-valuenow={70} />
    <div className={styles.legend}>{t('vueGuide.powerChart')} <small>● kW</small></div>
    <div className={styles.graph}>
      {[60, 40, 20, 0].map(n => <span key={n}>{n}</span>)}
      <svg viewBox="0 0 420 60" preserveAspectRatio="none" aria-hidden="true">
        <defs><linearGradient id={fill} x1="0" x2="0" y1="0" y2="1">
          <stop stopColor="#347dff" stopOpacity=".27" /><stop offset="1" stopColor="#347dff" stopOpacity=".015" />
        </linearGradient></defs>
        <path d={curve + ' L420 60 H0Z'} fill={`url(#${fill})`} />
        <path d={curve} fill="none" stroke="#347bff" strokeWidth="2" vectorEffect="non-scaling-stroke" />
      </svg>
    </div>
    <div className={styles.ticks}>{['14:00', '14:14', '14:28', '14:42'].map(time => <span key={time}>{time}</span>)}</div>
  </section>;
}

export function ChargingSpace() {
  const t = useT();
  const metrics = [
    ['clock', t('vueGuide.duration'), '00:42:18', ''],
    ['bolt', t('vueGuide.energy'), '29.38', 'kWh'],
    ['power', t('vueGuide.power'), '41.85', 'kW'],
    ['money', t('vueGuide.fee'), '35.26', t('vueGuide.yuan')],
  ] as const;
  const groups = [
    ['parking', t('vueGuide.spaceInfo'), [
      [t('vueGuide.number'), 'B2-086'], [t('vueGuide.garage'), t('vueGuide.lot')],
      [t('vueGuide.location'), t('vueGuide.floor') + ' · ' + t('vueGuide.zone')],
      [t('vueGuide.spaceType'), t('vueGuide.dedicated')],
      [t('vueGuide.plate'), <span className={styles.plate}>粤B·D08600</span>], [t('vueGuide.arrival'), '2026-12-22 13:56'],
    ]],
    ['charger', t('vueGuide.chargerInfo'), [
      [t('vueGuide.device'), 'CDZ-B2-086'], [t('vueGuide.state'), <span className={styles.online}>● {t('vueGuide.online')}</span>],
      [t('vueGuide.chargerType'), t('vueGuide.fast')], [t('vueGuide.rated'), '60 kW'],
    ]],
  ] as const;
  return <div className={styles.preview} data-guide="charging">
    <div className={styles.page}>
      <header className={styles.header}>
        <b><i>P</i>{t('vueGuide.parking')}</b>
        <span>{t('vueGuide.management')}　›　{t('vueGuide.details')}</span>
        <Glyph name="bell" /><img src="/vue-guide/avatar.svg" alt="" />{t('vueGuide.operator')}<Glyph name="down" />
      </header>
      <div className={styles.title}>
        <h2><Glyph name="back" />{t('vueGuide.details')}</h2>
        <div className={styles.controls}>
          <span><Glyph name="refresh" />{t('vueGuide.refresh')}</span>
          <Button className={styles.edit} aria-disabled="true">
            <Glyph name="edit" />{t('vueGuide.editSpace')}
          </Button>
        </div>
      </div>
      <section className={styles.overview}>
        <img src="/vue-guide/charging-space.png" alt="" />
        <div className={styles.identifier}>B2-086 <span>● {t('vueGuide.charging')}</span></div>
        <div className={styles.location}><Glyph name="pin" />{t('vueGuide.lot')}　/　{t('vueGuide.floor')}　/　{t('vueGuide.zone')}</div>
        <dl className={styles.metrics}>{metrics.map(([icon, label, value, unit]) =>
          <div key={icon}><dt><Glyph name={icon} />{label}</dt><dd>{value} <small>{unit}</small></dd></div>)}</dl>
      </section>
      <div className={styles.grid}>
        <section>{groups.map(([icon, title, fields]) => <div key={icon} className={styles.group}>
          <h3><Glyph name={icon} />{title}</h3>
          <dl>{fields.map(([key, value]) => <div key={key}><dt>{key}</dt><dd>{value}</dd></div>)}</dl>
        </div>)}</section>
        <Monitor />
      </div>
    </div>
  </div>;
}
