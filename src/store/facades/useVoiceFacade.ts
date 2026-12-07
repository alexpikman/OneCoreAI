import { useShallow } from 'zustand/react/shallow';
import { useOneCoreStore } from '../useOneCoreStore';

export function useVoiceFacade() {
  return useOneCoreStore(
    useShallow((s) => ({
      voiceConfig: s.voiceConfig,
      localVoiceModels: s.localVoiceModels,
      voiceModelsError: s.voiceModelsError,
      voiceRuntimeProbe: s.voiceRuntimeProbe,
      voiceProbeLoading: s.voiceProbeLoading,
      voiceServerStatus: s.voiceServerStatus,
      voiceInstallStatus: s.voiceInstallStatus,
      voiceServerBusy: s.voiceServerBusy,
      voiceState: s.voiceState,
      voiceError: s.voiceError,
      voiceInputLevel: s.voiceInputLevel,
      voiceLastTranscript: s.voiceLastTranscript,
      updateVoiceConfig: s.updateVoiceConfig,
      refreshVoiceModels: s.refreshVoiceModels,
      refreshVoiceRuntimeProbe: s.refreshVoiceRuntimeProbe,
      refreshVoiceServerStatus: s.refreshVoiceServerStatus,
      startVoiceServer: s.startVoiceServer,
      stopVoiceServer: s.stopVoiceServer,
      installVoiceEngine: s.installVoiceEngine,
      connectVoiceToProject: s.connectVoiceToProject,
      startVoiceModelDownload: s.startVoiceModelDownload,
      pauseVoiceModelDownload: s.pauseVoiceModelDownload,
      resumeVoiceModelDownload: s.resumeVoiceModelDownload,
      verifyVoiceModel: s.verifyVoiceModel,
      importLocalVoiceModel: s.importLocalVoiceModel,
      deleteVoiceModel: s.deleteVoiceModel,
      bindVoiceModel: s.bindVoiceModel,
      clearVoiceSecret: s.clearVoiceSecret,
      toggleVoiceMode: s.toggleVoiceMode,
      startVoiceRecording: s.startVoiceRecording,
      stopVoiceRecordingAndTranscribe: s.stopVoiceRecordingAndTranscribe,
      cancelVoiceRecording: s.cancelVoiceRecording,
      speakText: s.speakText,
      stopSpeaking: s.stopSpeaking,
      clearVoiceError: s.clearVoiceError,
    })),
  );
}
