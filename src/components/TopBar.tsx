import React from 'react';
import { Container } from 'lucide-react';

export type ActiveTab = 'workbench' | 'settings' | 'duplicates';

interface TopBarProps {
  activeTab: ActiveTab;
  onSelectTab: (tab: ActiveTab) => void;
  onOpenDockerModal: () => void;
}

export function TopBar({ activeTab, onSelectTab, onOpenDockerModal }: TopBarProps) {
  return (
    <header className="sticky top-0 z-30 bg-white border-b border-slate-200">
      <div className="max-w-[1440px] mx-auto px-4 sm:px-6 h-14 flex items-center justify-between gap-8">
        {/* Zone 1 : Titre unique sur une ligne */}
        <a
          href="#top"
          onClick={(e) => {
            e.preventDefault();
            onSelectTab('workbench');
          }}
          className="font-display text-lg font-bold tracking-tight text-slate-900 whitespace-nowrap shrink-0"
        >
          Bourse Vaud
        </a>

        {/* Zone 2 : Navigation principale concise */}
        <nav aria-label="Navigation principale" className="flex items-center gap-6 overflow-x-auto">
          <button
            type="button"
            onClick={() => onSelectTab('workbench')}
            className={`py-4 text-sm font-medium border-b-2 transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
              activeTab === 'workbench'
                ? 'border-emerald-900 text-emerald-950'
                : 'border-transparent text-slate-600 hover:text-slate-900'
            }`}
          >
            Traitement du lot
          </button>
          <button
            type="button"
            onClick={() => onSelectTab('settings')}
            className={`py-4 text-sm font-medium border-b-2 transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
              activeTab === 'settings'
                ? 'border-emerald-900 text-emerald-950'
                : 'border-transparent text-slate-600 hover:text-slate-900'
            }`}
          >
            Paramètres &amp; MCH2
          </button>
          <button
            type="button"
            onClick={() => onSelectTab('duplicates')}
            className={`py-4 text-sm font-medium border-b-2 transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
              activeTab === 'duplicates'
                ? 'border-emerald-900 text-emerald-950'
                : 'border-transparent text-slate-600 hover:text-slate-900'
            }`}
          >
            Contrôle doublons
          </button>
        </nav>

        {/* Zone 3 : Action primaire unique */}
        <div className="flex items-center shrink-0">
          <button
            type="button"
            onClick={onOpenDockerModal}
            className="inline-flex items-center gap-2 px-3.5 py-2 text-xs font-medium text-slate-800 bg-slate-100 hover:bg-slate-200 border border-slate-200 rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            <Container className="w-3.5 h-3.5 text-emerald-900" aria-hidden="true" />
            <span>Déploiement Docker</span>
          </button>
        </div>
      </div>
    </header>
  );
}
