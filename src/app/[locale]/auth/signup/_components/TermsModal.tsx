"use client";

import LegalModal from "@/components/legal/LegalModal";

interface TermsModalProps {
  onClose: () => void;
}

export default function TermsModal({ onClose }: TermsModalProps) {
  return <LegalModal document="terms" onClose={onClose} />;
}
