const PLACEHOLDER_BY_TYPE: Record<string, string> = {
  aiQuery: 'What do you want to query?',
  aiAssert: 'What do you want to assert?',
  aiTap: 'What element do you want to tap?',
  aiDoubleClick: 'What element do you want to double-click?',
  aiHover: 'What element do you want to hover over?',
  aiInput: 'Format: <value> | <element>\nExample: hello world | search box',
  aiRightClick: 'What element do you want to right-click?',
  aiKeyboardPress:
    'Format: <key> | <element (optional)>\nExample: Enter | text field',
  aiScroll:
    'Format: <direction> <amount> | <element (optional)>\nExample: down 500 | main content',
  aiLocate: 'What element do you want to locate?',
  aiBoolean: 'What do you want to check (returns true/false)?',
  aiNumber: 'What number do you want to extract?',
  aiString: 'What text do you want to extract?',
  aiAsk: 'What do you want to ask?',
  aiWaitFor: 'What condition do you want to wait for?',
};

// Get placeholder text based on run type
export const getPlaceholderForType = (type: string): string => {
  if (Object.hasOwn(PLACEHOLDER_BY_TYPE, type)) {
    return PLACEHOLDER_BY_TYPE[type];
  }
  return 'What do you want to do?';
};
