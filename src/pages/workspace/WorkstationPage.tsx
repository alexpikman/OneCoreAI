import React, { useState } from 'react';
import { useOneCoreStore } from '../../store/useOneCoreStore';
import { CenterAgentPane } from '../../components/workstation/CenterAgentPane';
import { RightInspectorPane } from '../../components/workstation/RightInspectorPane';

export const WorkstationPage: React.FC = () => {
  const { chatVisibility, updateChatVisibility } = useOneCoreStore();
  const [mobileInspectorOpen, setMobileInspectorOpen] = useState(false);

  const toggleInspector = () => {
    if (window.matchMedia('(min-width: 1024px)').matches) {
      updateChatVisibility({ showRightInspector: !chatVisibility.showRightInspector });
      return;
    }
    setMobileInspectorOpen((open) => !open);
  };

  return (
    <div className="relative flex-1 min-h-0 min-w-0 flex flex-col lg:flex-row gap-3 overflow-hidden">
      <CenterAgentPane onToggleInspector={toggleInspector} mobileInspectorOpen={mobileInspectorOpen} />
      {(chatVisibility.showRightInspector || mobileInspectorOpen) && (
        <RightInspectorPane
          mobileOpen={mobileInspectorOpen}
          onCloseMobile={() => setMobileInspectorOpen(false)}
        />
      )}
      {mobileInspectorOpen && (
        <button
          type="button"
          aria-label="Закрыть панели чата"
          onClick={() => setMobileInspectorOpen(false)}
          className="fixed inset-0 z-40 bg-black/40 backdrop-blur-[1px] lg:hidden"
        />
      )}
    </div>
  );
};
