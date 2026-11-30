import { Link } from '@rspress/core/theme-original';
import {
  ArrowRight,
  ArrowUpRight,
  Bluetooth,
  Bot,
  Car,
  Eye,
  Globe,
  type LucideIcon,
  Monitor,
  Plug,
  Smartphone,
  TabletSmartphone,
  Wrench,
} from 'lucide-react';
import { useI18n, useI18nUrl } from '../i18n';
import './AgentVision.css';

interface Platform {
  name: string;
  packageName: string;
  href: string;
  icon: LucideIcon;
}

interface ConnectTarget {
  label: string;
  icon: LucideIcon;
}

const TEST_EVERYTHING_REPO_URL =
  'https://github.com/web-infra-dev/midscene-test-everything';

export function PlatformHub() {
  const t = useI18n();
  const tUrl = useI18nUrl();

  const builtInPlatforms: Platform[] = [
    {
      name: t('platformWeb'),
      packageName: '@midscene/web',
      href: '/integrate-with-playwright',
      icon: Globe,
    },
    {
      name: 'Android',
      packageName: '@midscene/android',
      href: '/platforms/android',
      icon: Smartphone,
    },
    {
      name: 'iOS',
      packageName: '@midscene/ios',
      href: '/platforms/ios',
      icon: Smartphone,
    },
    {
      name: 'HarmonyOS',
      packageName: '@midscene/harmony',
      href: '/platforms/harmonyos',
      icon: TabletSmartphone,
    },
    {
      name: t('platformDesktop'),
      packageName: '@midscene/computer',
      href: '/platforms/desktop',
      icon: Monitor,
    },
  ];

  const connectTargets: ConnectTarget[] = [
    { label: t('platformTargetRobot'), icon: Bot },
    { label: t('platformTargetHid'), icon: Bluetooth },
    { label: t('platformTargetCar'), icon: Car },
    { label: t('platformTargetCustom'), icon: Wrench },
  ];

  return (
    <div className="platform-hub">
      <div className="platform-hub__builtins">
        {builtInPlatforms.map(({ name, packageName, href, icon: Icon }) => (
          <Link
            key={packageName}
            href={tUrl(href)}
            className="platform-hub__tile"
          >
            <div className="platform-hub__tile-head">
              <span className="platform-hub__icon" aria-hidden="true">
                <Icon size={16} strokeWidth={1.75} />
              </span>
              <strong>{name}</strong>
            </div>
            <code>{packageName}</code>
          </Link>
        ))}
      </div>

      <div className="platform-hub__api">
        <div className="platform-hub__api-call">
          <span className="platform-hub__api-label">
            {t('platformsApiLabel')}
          </span>
          <code>
            <span>await</span> agent.<strong>aiAct</strong>(
            <span>'{t('platformsApiPrompt')}'</span>)
          </code>
        </div>
        <span className="platform-hub__contract">
          <Eye size={13} strokeWidth={1.85} aria-hidden="true" />
          <span>{t('platformsVisionContract')}</span>
        </span>
      </div>

      <div className="platform-hub__bridge" aria-hidden="true">
        <span>{t('platformsConnectBridge')}</span>
      </div>

      <div className="platform-hub__connect">
        <div className="platform-hub__connect-head">
          <div className="platform-hub__connect-title">
            <Plug size={14} strokeWidth={1.8} aria-hidden="true" />
            <strong>{t('platformsConnectTitle')}</strong>
            <span className="platform-hub__connect-desc">
              {t('platformsConnectDesc')}
            </span>
          </div>
          <div className="platform-hub__connect-actions">
            <Link
              href={tUrl('/midscene-connect')}
              className="platform-hub__connect-link"
            >
              <span>{t('platformsConnectGuide')}</span>
              <ArrowRight size={13} strokeWidth={1.75} aria-hidden="true" />
            </Link>
            <a
              href={TEST_EVERYTHING_REPO_URL}
              target="_blank"
              rel="noreferrer"
              className="platform-hub__connect-link"
            >
              <span>{t('platformsConnectRepo')}</span>
              <ArrowUpRight size={13} strokeWidth={1.75} aria-hidden="true" />
            </a>
          </div>
        </div>

        <ul className="platform-hub__targets">
          {connectTargets.map(({ label, icon: Icon }) => (
            <li key={label} className="platform-hub__target">
              <Icon size={13} strokeWidth={1.8} aria-hidden="true" />
              <span>{label}</span>
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}
