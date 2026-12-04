/** @type {import('tailwindcss').Config} */
export default {
  content: ['./index.html', './src/**/*.{ts,tsx}'],
  theme: {
    extend: {
      colors: {
        // 画布层级：从最深的工作区到浮层，仅 5 级，避免出现一堆近似黑色
        canvas: '#111113',
        shell: '#151517',
        surface: '#1b1b1f',
        overlay: '#29292f',
        // 分割线只用三档透明度
        line: {
          DEFAULT: 'rgba(255,255,255,0.11)',
          soft: 'rgba(255,255,255,0.065)',
          strong: 'rgba(255,255,255,0.18)',
        },
        // 文字层级：主 / 次 / 弱 / 不可用
        ink: {
          1: '#f0f1f4',
          2: '#c8cad1',
          3: '#a3a6af',
          4: '#8b8e97',
        },
        // 强调色只用于焦点、选中、进度与链接
        accent: '#9db1e8',
        // 主操作使用暖白，形成唯一的高对比落点
        bone: {
          DEFAULT: '#ebe7dc',
          hover: '#f7f3e9',
        },
        success: '#72c3a1',
        warning: '#ddb47c',
        danger: '#e58b83',
      },
      fontFamily: {
        sans: [
          'Segoe UI', 'Noto Sans SC', 'Microsoft YaHei UI',
          'Microsoft YaHei', 'system-ui', 'sans-serif',
        ],
        display: [
          'Segoe UI Variable Display', 'Segoe UI', 'Noto Sans SC', 'Microsoft YaHei UI',
          'Microsoft YaHei', 'system-ui', 'sans-serif',
        ],
        mono: ['JetBrains Mono', 'Cascadia Mono', 'SF Mono', 'Consolas', 'monospace'],
      },
      fontSize: {
        micro: ['11px', { lineHeight: '16px' }],
        meta: ['12px', { lineHeight: '18px' }],
        ui: ['13px', { lineHeight: '19px' }],
        body: ['14px', { lineHeight: '20px' }],
        title: ['16px', { lineHeight: '23px' }],
        display: ['20px', { lineHeight: '27px' }],
      },
      borderRadius: {
        sm: '4px',
        md: '6px',
        lg: '8px',
      },
      boxShadow: {
        pop: '0 14px 34px -12px rgba(0,0,0,0.72), 0 1px 0 rgba(255,255,255,0.03) inset',
        drawer: '-24px 0 60px -28px rgba(0,0,0,0.9)',
        toast: '0 16px 36px -16px rgba(0,0,0,0.85)',
      },
      maxWidth: {
        content: '1120px',
      },
      transitionTimingFunction: {
        out: 'cubic-bezier(0.22, 0.61, 0.36, 1)',
      },
      keyframes: {
        rise: {
          from: { opacity: '0', transform: 'translateY(4px)' },
          to: { opacity: '1', transform: 'translateY(0)' },
        },
        drawerIn: {
          from: { opacity: '0', transform: 'translateX(14px)' },
          to: { opacity: '1', transform: 'translateX(0)' },
        },
        fade: {
          from: { opacity: '0' },
          to: { opacity: '1' },
        },
        eq: {
          '0%, 100%': { transform: 'scaleY(0.35)', opacity: '0.5' },
          '50%': { transform: 'scaleY(1)', opacity: '1' },
        },
      },
      animation: {
        rise: 'rise 0.18s cubic-bezier(0.22,0.61,0.36,1) both',
        drawer: 'drawerIn 0.22s cubic-bezier(0.22,0.61,0.36,1) both',
        fade: 'fade 0.16s ease both',
        eq: 'eq 0.8s ease-in-out infinite',
      },
    },
  },
  plugins: [],
}
