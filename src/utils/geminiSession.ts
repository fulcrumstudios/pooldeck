let sessionGeminiApiKey = '';

export const getSessionGeminiApiKey = (): string => sessionGeminiApiKey;

export const setSessionGeminiApiKey = (key: string): void => {
  sessionGeminiApiKey = key.trim();
};
