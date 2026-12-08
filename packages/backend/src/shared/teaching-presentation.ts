const titleLimit = 60;
const bulletLimit = 100;
const slideLimit = 16;
const bulletsPerSlide = 5;

export interface TeachingPresentation {
  title: string;
  slides: { title: string; bullets: string[] }[];
}

const titleSchema = { type: 'string', minLength: 1, maxLength: titleLimit };
export const teachingPresentationSchema = {
  type: 'object', additionalProperties: false, required: ['title', 'slides'],
  properties: { title: titleSchema, slides: {
    type: 'array', minItems: 1, maxItems: slideLimit, items: {
      type: 'object', additionalProperties: false, required: ['title', 'bullets'],
      properties: { title: titleSchema, bullets: {
        type: 'array', minItems: 1, maxItems: bulletsPerSlide, items: { type: 'string', minLength: 1, maxLength: bulletLimit },
      } },
    },
  } },
};

function isObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function isSlideText(value: unknown, maxLength: number): value is string {
  return typeof value === 'string' && Boolean(value.trim()) && value.length <= maxLength && !/[\u0000-\u001f\u007f]/u.test(value);
}

export function isTeachingPresentation(value: unknown): value is TeachingPresentation {
  return isObject(value) && Object.keys(value).length === 2 && isSlideText(value.title, titleLimit)
    && Array.isArray(value.slides) && value.slides.length >= 1 && value.slides.length <= slideLimit
    && value.slides.every((slide: unknown) => isObject(slide) && Object.keys(slide).length === 2 && isSlideText(slide.title, titleLimit)
      && Array.isArray(slide.bullets) && slide.bullets.length >= 1 && slide.bullets.length <= bulletsPerSlide
      && slide.bullets.every((bullet: unknown) => isSlideText(bullet, bulletLimit)));
}
