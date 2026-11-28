import { useEffect, useRef, useState, type ComponentRef } from 'react';
import { Platform, Pressable, StyleSheet, Text, View, useWindowDimensions, type ViewStyle } from 'react-native';
import { ChevronUp, Maximize2, MessageCircle, Minus, Minimize2, X } from 'lucide-react-native';
import { ChatScreen, type ChatScreenProps } from './AccountChat';
import { colors } from './theme';

export type WebChatMode = 'open' | 'minimized' | 'maximized' | 'closed';

type WebChatProps = Omit<ChatScreenProps, 'embedded' | 'visible'> & {
  mode: WebChatMode;
  onModeChange: (mode: WebChatMode) => void;
  bottomInset?: number;
};

export function WebChat(props: WebChatProps) {
  return Platform.OS === 'web' ? <ChatWindow {...props} /> : null;
}

function ChatWindow({ mode, onModeChange, bottomInset = 0, onRequireAccount, ...chat }: WebChatProps) {
  const { width, height } = useWindowDimensions();
  const viewport = useVisualViewport();
  const windowRef = useRef<ComponentRef<typeof View>>(null);
  const restoreRef = useRef<ComponentRef<typeof View>>(null);
  const previousFocus = useRef<HTMLElement | null>(null);
  const restoreMode = useRef<'open' | 'maximized'>('open');
  const visible = mode === 'open' || mode === 'maximized';
  const condensed = mode === 'minimized';
  const compact = width < 620;
  const gap = compact ? 10 : 20;
  const lift = viewport?.lift ?? 0;
  const bottom = Math.max(bottomInset, lift) + gap;
  const availableHeight = Math.max(0, (viewport?.height ?? height) - Math.max(0, bottomInset - lift) - gap * 2);
  const frameWidth = Math.min(Math.max(0, width - gap * 2), mode === 'maximized' ? 880 : condensed ? 265 : 414);
  const frameHeight = visible ? Math.min(availableHeight, mode === 'maximized' ? 850 : compact ? 560 : 590) : undefined;

  useEffect(() => {
    if (mode === 'open' || mode === 'maximized') restoreMode.current = mode;
    if (mode === 'closed') {
      previousFocus.current?.focus();
      previousFocus.current = null;
      return;
    }
    if (mode === 'minimized') {
      if (restoreRef.current instanceof HTMLElement) restoreRef.current.focus();
      return;
    }
    if (!previousFocus.current && document.activeElement instanceof HTMLElement) {
      previousFocus.current = document.activeElement;
      if (windowRef.current instanceof HTMLElement) windowRef.current.focus();
    }
  }, [mode]);

  useEffect(() => {
    if (!visible) return;
    const handleEscape = (event: KeyboardEvent) => {
      const frame = windowRef.current;
      if (event.key !== 'Escape' || !(frame instanceof HTMLElement) ||
        !(event.target instanceof Node) || !frame.contains(event.target)) return;
      onModeChange('minimized');
    };
    document.addEventListener('keydown', handleEscape);
    return () => document.removeEventListener('keydown', handleEscape);
  }, [onModeChange, visible]);

  const title = chat.t('chat.title');
  return (
    <View
      ref={windowRef}
      tabIndex={-1}
      accessibilityLabel={title}
      accessibilityElementsHidden={mode === 'closed'}
      importantForAccessibility={mode === 'closed' ? 'no-hide-descendants' : 'auto'}
      style={[
        styles.frame,
        { width: frameWidth, height: frameHeight, right: gap, bottom },
        mode === 'closed' && styles.hidden,
      ]}
    >
      <View style={styles.bar}>
        {condensed ? (
          <Pressable ref={restoreRef} accessibilityRole="button" accessibilityLabel={chat.t('chat.windowRestore')}
            onPress={() => onModeChange(restoreMode.current)} style={styles.restore}>
            <Title label={title} />
            <ChevronUp size={18} color="#DDE9FF" />
          </Pressable>
        ) : (
          <>
            <Title label={title} />
            <WindowControl label={chat.t('chat.windowMinimize')} Icon={Minus} onPress={() => onModeChange('minimized')} />
            <WindowControl
              label={chat.t(mode === 'maximized' ? 'chat.windowRestore' : 'chat.windowMaximize')}
              Icon={mode === 'maximized' ? Minimize2 : Maximize2}
              onPress={() => onModeChange(mode === 'maximized' ? 'open' : 'maximized')}
            />
          </>
        )}
        <WindowControl label={chat.t('chat.windowClose')} Icon={X} onPress={() => onModeChange('closed')} />
      </View>
      <View style={[styles.content, !visible && styles.hidden]}
        accessibilityElementsHidden={!visible} importantForAccessibility={visible ? 'auto' : 'no-hide-descendants'}>
        <ChatScreen {...chat} embedded visible={visible} onRequireAccount={() => {
          onModeChange('closed');
          onRequireAccount();
        }} />
      </View>
    </View>
  );
}

function Title({ label }: { label: string }) {
  return (
    <View style={styles.heading}>
      <View style={styles.mark}><MessageCircle color="#FFFFFF" size={17} /></View>
      <Text style={styles.title} numberOfLines={1}>{label}</Text>
    </View>
  );
}

function WindowControl({ label, Icon, onPress }: { label: string; Icon: typeof X; onPress: () => void }) {
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={label} onPress={onPress}
      style={({ pressed }) => [styles.control, pressed && styles.controlActive]}>
      <Icon color="#DDE9FF" size={18} />
    </Pressable>
  );
}

function useVisualViewport() {
  const [viewport, setViewport] = useState<{ height: number; lift: number }>();
  useEffect(() => {
    const visual = window.visualViewport;
    if (!visual) return;
    const update = () => setViewport((previous) => {
      const height = visual.height;
      const lift = Math.max(0, window.innerHeight - height - visual.offsetTop);
      return previous?.height === height && previous.lift === lift ? previous : { height, lift };
    });
    update();
    visual.addEventListener('resize', update);
    visual.addEventListener('scroll', update);
    window.addEventListener('resize', update);
    return () => {
      visual.removeEventListener('resize', update);
      visual.removeEventListener('scroll', update);
      window.removeEventListener('resize', update);
    };
  }, []);
  return viewport;
}

const styles = StyleSheet.create({
  frame: {
    position: 'fixed' as ViewStyle['position'],
    zIndex: 40,
    borderRadius: 17,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.line,
    overflow: 'hidden',
    boxShadow: '0 14px 44px rgba(14, 29, 62, 0.22)',
  },
  hidden: { display: 'none' },
  bar: { paddingHorizontal: 9, minHeight: 53, gap: 2, flexDirection: 'row', alignItems: 'center', backgroundColor: colors.navy },
  heading: { marginLeft: 3, flex: 1, minWidth: 0, flexDirection: 'row', alignItems: 'center', gap: 8 },
  mark: { width: 30, height: 30, borderRadius: 10, alignItems: 'center', justifyContent: 'center', backgroundColor: colors.primary },
  title: { color: '#FFFFFF', fontSize: 14, fontWeight: '800', flexShrink: 1 },
  control: { width: 44, height: 44, borderRadius: 9, alignItems: 'center', justifyContent: 'center' },
  controlActive: { backgroundColor: '#294064' },
  restore: { flex: 1, flexDirection: 'row', alignItems: 'center', gap: 5, minHeight: 44, minWidth: 0, paddingRight: 5 },
  content: { flex: 1, minHeight: 0, backgroundColor: colors.canvas },
});
