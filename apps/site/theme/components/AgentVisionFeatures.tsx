import { Compass, Crosshair, ScanEye } from 'lucide-react';
import { useI18n } from '../i18n';
import './AgentVisionFeatures.css';

export function AgentVisionFeatures() {
  const t = useI18n();

  const cards = [
    {
      index: '01',
      icon: Compass,
      title: t('visionFeaturePlanTitle'),
      description: t('visionFeaturePlanDesc'),
    },
    {
      index: '02',
      icon: Crosshair,
      title: t('visionFeatureActTitle'),
      description: t('visionFeatureActDesc'),
    },
    {
      index: '03',
      icon: ScanEye,
      title: t('visionFeatureVerifyTitle'),
      description: t('visionFeatureVerifyDesc'),
    },
  ];

  return (
    <div className="vision-features">
      <div className="vision-features__grid">
        {cards.map(({ index, icon: Icon, title, description }) => (
          <div key={index} className="vision-features__card">
            <div className="vision-features__top">
              <span className="vision-features__icon" aria-hidden="true">
                <Icon size={16} strokeWidth={1.6} />
              </span>
              <span className="vision-features__index" aria-hidden="true">
                {index}
              </span>
            </div>
            <div className="vision-features__body">
              <strong>{title}</strong>
              <p>{description}</p>
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}
