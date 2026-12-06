/**
 * react-quill-new for jsdom page tests: a textarea that reports what is typed as HTML paragraphs, like Quill's user edits
 * (onChange(html, delta, "user")). Quill itself needs a real browser selection API.
 */
import { forwardRef, useImperativeHandle, useRef } from 'react';

const ReactQuill = forwardRef(function ReactQuill({ value = '', onChange, placeholder, readOnly }, ref) {
  const el = useRef(null);
  useImperativeHandle(ref, () => ({ getEditor: () => ({ root: el.current || document.createElement('div') }) }), []);
  return (
    <textarea
      ref={el}
      data-quill-mock="true"
      aria-label="Article text"
      placeholder={placeholder}
      readOnly={readOnly}
      value={value}
      onChange={(e) => onChange?.(e.target.value, null, 'user')}
    />
  );
});
ReactQuill.Quill = null;
export default ReactQuill;
