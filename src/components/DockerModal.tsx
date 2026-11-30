import React from 'react';
import { X, Container } from 'lucide-react';

interface DockerModalProps {
  isOpen: boolean;
  onClose: () => void;
}

export function DockerModal({ isOpen, onClose }: DockerModalProps) {
  if (!isOpen) return null;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="docker-modal-title"
      className="fixed inset-0 z-50 bg-slate-900/50 flex items-center justify-center p-4"
    >
      <div className="bg-white border border-slate-200 rounded-lg w-full max-w-2xl overflow-hidden">
        <div className="px-5 py-3.5 border-b border-slate-200 flex items-center justify-between">
          <div className="flex items-center gap-2">
            <Container className="w-4 h-4 text-emerald-900" aria-hidden="true" />
            <h2 id="docker-modal-title" className="font-display text-base font-bold text-slate-900">
              Déploiement 100 % local en Docker avec Ollama (CPU uniquement)
            </h2>
          </div>
          <button
            type="button"
            aria-label="Fermer la fenêtre Docker"
            onClick={onClose}
            className="p-1.5 text-slate-500 hover:text-slate-900 rounded-md hover:bg-slate-100 cursor-pointer"
          >
            <X className="w-4 h-4" aria-hidden="true" />
          </button>
        </div>

        <div className="p-5 space-y-4 text-sm text-slate-700">
          <p>
            Le fichier <span className="font-mono text-xs bg-slate-100 px-1.5 py-0.5 rounded">docker-compose.yml</span>{' '}
            démarre l’application et un conteneur <strong>Ollama CPU uniquement</strong> (sans carte graphique et
            sans aucune connexion cloud).
          </p>

          <div className="space-y-1.5">
            <p className="text-xs font-semibold text-slate-900">1. Démarrer l’application + Ollama CPU</p>
            <pre className="p-3 bg-slate-900 text-slate-100 rounded-md text-xs font-mono overflow-x-auto">
{`docker compose up -d --build`}
            </pre>
          </div>

          <div className="space-y-1.5">
            <p className="text-xs font-semibold text-slate-900">
              2. Installer un modèle léger adapté au CPU (une seule fois)
            </p>
            <pre className="p-3 bg-slate-900 text-slate-100 rounded-md text-xs font-mono overflow-x-auto">
{`docker exec -it bourse-vaud-ollama ollama pull qwen2.5:1.5b`}
            </pre>
            <p className="text-xs text-slate-500">
              Alternative sans modèle IA : choisissez <strong>OCR local + extraction directe sans IA</strong> dans
              Paramètres &amp; MCH2 pour traiter vos factures instantanément sans Ollama.
            </p>
          </div>

          <div className="space-y-1.5">
            <p className="text-xs font-semibold text-slate-900">3. Confidentialité &amp; Persistance</p>
            <ul className="list-disc pl-5 text-xs text-slate-600 space-y-1">
              <li>
                <strong>100 % auto-hébergé :</strong> Aucune API externe ni sous-traitance cloud. Vos factures
                restent strictement dans votre conteneur local.
              </li>
              <li>
                <strong>Zéro stockage PDF :</strong> Les PDF importés restent en mémoire vive durant la session et
                sont oubliés dès l’export ZIP (<span className="font-mono">pain.001.001.09.ch.03</span>,{' '}
                <span className="font-mono">factures_pdf/</span> et{' '}
                <span className="font-mono">factures_exclues/</span>).
              </li>
              <li>
                <strong>Volumes Docker :</strong> <span className="font-mono">/app/data/boursier.db</span>{' '}
                (paramètres + doublons) et <span className="font-mono">ollama_models</span> (modèle CPU).
              </li>
            </ul>
          </div>
        </div>

        <div className="px-5 py-3 border-t border-slate-200 bg-slate-50 flex justify-end">
          <button
            type="button"
            onClick={onClose}
            className="px-4 py-2 text-xs font-medium text-white bg-emerald-900 hover:bg-emerald-950 rounded-md cursor-pointer"
          >
            Compris
          </button>
        </div>
      </div>
    </div>
  );
}
