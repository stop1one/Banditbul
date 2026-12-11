import { APP_NAME } from "./config";

/** 반딧불 한 마리가 펼친 책을 비추는 로고. 책은 글자색, 불빛은 강조색을 따른다. */
export function Logo({ size = 24 }: { size?: number }) {
  return (
    <svg className="logo" width={size} height={size} viewBox="0 0 32 32" role="img" aria-label={`${APP_NAME} 로고`}>
      <circle className="halo" cx="21.5" cy="8" r="7" />
      <circle className="halo inner" cx="21.5" cy="8" r="4.2" />
      <circle className="light" cx="21.5" cy="8" r="2.4" />
      <path
        className="book" fill="none" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round"
        d="M16 17.2c-2.6-1.9-6.3-2.2-9.5-1.4v10.4c3.2-.8 6.9-.5 9.5 1.4 2.6-1.9 6.3-2.2 9.5-1.4V15.8c-3.2-.8-6.9-.5-9.5 1.4zm0 0v10.4"
      />
    </svg>
  );
}

export function Brand({ size = 24 }: { size?: number }) {
  return <span className="brand"><Logo size={size} /><span className="brand-name">{APP_NAME}</span></span>;
}
