export const getSelectTheme = (isDarkMode: boolean) => ({
  optionSelectedBg: isDarkMode ? '#2a2d32' : '#f3f3f4',
  optionActiveBg: isDarkMode ? '#2a2d32' : '#f3f3f4',
  optionSelectedFontWeight: 500,
  activeBorderColor: isDarkMode ? '#595d63' : '#d9d9dc',
  hoverBorderColor: isDarkMode ? '#595d63' : '#d9d9dc',
  activeOutlineColor: 'transparent',
});
