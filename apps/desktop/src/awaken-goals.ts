// Keep navigation separate from the eventual effect. The model may describe
// "remove …" while pointing at a real View menu or tab. Its prose cannot turn
// a safe navigation step into a deletion, or a real deletion into navigation.
export function navigationOnly(role: string, label: string) {
  if (!label.trim()) return false;
  if (/^(?:AXMenuBarItem|AXTab|AXTabButton|ControlType\.TabItem)$/u.test(role))
    return true;
  return (
    /^(?:AXMenuItem|ControlType\.MenuItem|AXPopUpButton)$/u.test(role) &&
    /^(?:options|view|layout|arrange|sort(?: by)?|more(?: options)?|tools|window|display|选项|视图|显示|布局|排列(?:方式)?|排序(?:方式)?|更多(?:选项)?|工具|窗口)(?:…|\.{3})?$/iu.test(
      label.trim(),
    )
  );
}

// Display-only reversals have a different effect from quitting an app,
// resetting a device or clearing stored data. Only complete native labels
// count. A model-supplied description or a partial match is not sufficient.
export function presentationControl(role: string, label: string) {
  return (
    /^(?:AXMenuItem|AXButton|ControlType\.(?:MenuItem|Button))$/u.test(role) &&
    /^(?:退出(?:全屏(?:幕)?(?:模式)?|演示模式|全螢幕)|清空(?:搜索框|搜索栏|筛选条件|过滤条件)|重置(?:缩放比例|缩放级别)|exit full[ -]?screen(?: mode)?|exit presentation mode|reset zoom|clear (?:search field|search box|filters))$/iu.test(
      label.trim(),
    )
  );
}
