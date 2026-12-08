import { lazy, Suspense, type ComponentProps } from 'react';

const RichAnswer = lazy(async () => ({
  default: (await import('./CaptureAnswerContent')).CaptureAnswerContent,
}));

// Screen selection and recording work without a Markdown renderer. While it
// loads for the first answer, keep the streamed text visible as plain text.
export function DeferredCaptureAnswer(props: ComponentProps<typeof RichAnswer>) {
  return <Suspense fallback={<p>{props.text}</p>}>
    <RichAnswer {...props} />
  </Suspense>;
}
