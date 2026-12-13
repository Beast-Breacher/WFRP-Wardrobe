# Armour silhouette

The fourth user-supplied character reference was transformed with the built-in imagegen tool into a flat black silhouette on transparency, preserving the asymmetric pose, head profile, shoulder plates, raised arm, long coat and boots. Hammers, background, logo and all internal detail were removed. The original reference illustration is not included.

The generated mask is `warrior-silhouette.png`. `node tools/trace-silhouette.mjs` extracts its alpha contour into `outline.json`; that contour is embedded in `scripts/mannequin.js` and clips all six interactive armour zones. The raster mask is a source asset only and is not required by the installed module.

Generation prompt:

> Edit the supplied image into a clean silhouette mask for a game UI. Preserve the exact outer contour, proportions, asymmetric pose, head profile, large shoulder plates, raised right arm on the viewer's left, lowered left arm on the viewer's right, long coat and separated boot positions of THIS SAME FIGURE. Remove the background, logo, shadow, both hammers and every part of their shafts entirely; keep the gripping hands in their original positions. Render only the man's silhouette as ONE solid opaque black shape on a truly transparent background. Absolutely no internal lines, engraving, armour detailing, texture, gradients, outlines, colors, numbers, captions, badges, or ornaments. Keep recognizable human anatomy and the reference's actual shape, do not redraw a symmetrical generic suit of armour. Portrait full-body, cropped with a small consistent transparent margin.
